package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.answerBotChannelGroup
import com.anzhiyu.yuyucode.kit.client.answerBotChannelReply
import com.anzhiyu.yuyucode.kit.client.answerBotMemoryProposal
import com.anzhiyu.yuyucode.kit.client.answerBotSshAccess
import com.anzhiyu.yuyucode.kit.client.answerBotTargetAccess
import com.anzhiyu.yuyucode.kit.client.archiveBotChat
import com.anzhiyu.yuyucode.kit.client.bindBotChannel
import com.anzhiyu.yuyucode.kit.client.bot
import com.anzhiyu.yuyucode.kit.client.botDeliveryAction
import com.anzhiyu.yuyucode.kit.client.botMemoryProposals
import com.anzhiyu.yuyucode.kit.client.botSpaceAdd
import com.anzhiyu.yuyucode.kit.client.botSpaceList
import com.anzhiyu.yuyucode.kit.client.botWorkspaceClean
import com.anzhiyu.yuyucode.kit.client.botWorkspaceList
import com.anzhiyu.yuyucode.kit.client.botWorkspaceRead
import com.anzhiyu.yuyucode.kit.client.botWorkspaceReveal
import com.anzhiyu.yuyucode.kit.client.checkBotFolder
import com.anzhiyu.yuyucode.kit.client.connectBotChannel
import com.anzhiyu.yuyucode.kit.client.copyBotWorkAsMySession
import com.anzhiyu.yuyucode.kit.client.createBotWebhook
import com.anzhiyu.yuyucode.kit.client.deleteBotChat
import com.anzhiyu.yuyucode.kit.client.disconnectBotChannel
import com.anzhiyu.yuyucode.kit.client.dismissIdleBots
import com.anzhiyu.yuyucode.kit.client.exportBot
import com.anzhiyu.yuyucode.kit.client.moveBotHome
import com.anzhiyu.yuyucode.kit.client.moveBotRequest
import com.anzhiyu.yuyucode.kit.client.moveBotRequestToFront
import com.anzhiyu.yuyucode.kit.client.newBotChat
import com.anzhiyu.yuyucode.kit.client.removeBotChannelGroup
import com.anzhiyu.yuyucode.kit.client.removeBotWebhook
import com.anzhiyu.yuyucode.kit.client.renameBotChat
import com.anzhiyu.yuyucode.kit.client.resetBotMain
import com.anzhiyu.yuyucode.kit.client.restoreBotChat
import com.anzhiyu.yuyucode.kit.client.rotateBotWebhook
import com.anzhiyu.yuyucode.kit.client.sendBotChat
import com.anzhiyu.yuyucode.kit.client.setBotChatLevel
import com.anzhiyu.yuyucode.kit.client.setBotDefaultChat
import com.anzhiyu.yuyucode.kit.client.sshVault
import com.anzhiyu.yuyucode.kit.client.startBotChannelPairing
import com.anzhiyu.yuyucode.kit.client.testBotChannel
import com.anzhiyu.yuyucode.kit.client.unbindBotChannelOwner
import com.anzhiyu.yuyucode.kit.client.updateBotWebhook
import com.anzhiyu.yuyucode.kit.client.uploadBotAvatar
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.loadTestResourceText
import java.util.Base64

/**
 * Verifies Bots v2 domain models, unified grants, Managed SSH, multi-chat & dynamic default chat,
 * native permission mode ceilings, 3-state delivery, webhooks, 1:1 external channels, Bot memory
 * scope, all 8 new bot_* thread entries & ThreadRequest extraction, host events, and v2 RPCs.
 */
class BotTypesV2Test {

    private fun parseObj(raw: String): JsonObject =
        YuyuJson.parseToJsonElement(raw) as JsonObject

    @Test
    fun `decodes twelve origami presets and legacy aliases`() {
        assertEquals(12, BotAvatarPreset.ALL_PRESETS.size)
        assertEquals(BotAvatarPreset.Whale, BotAvatarPreset.fromRaw("whale"))
        assertEquals(BotAvatarPreset.Whale, BotAvatarPreset.fromRaw("spark"))
        assertEquals(BotAvatarPreset.Fox, BotAvatarPreset.fromRaw("architect"))
        assertEquals(BotAvatarPreset.Penguin, BotAvatarPreset.fromRaw("sentinel"))
        assertEquals(BotAvatarPreset.Bear, BotAvatarPreset.fromRaw("scribe"))
        assertEquals(BotAvatarPreset.Rabbit, BotAvatarPreset.fromRaw("courier"))
        assertEquals(BotAvatarPreset.Lion, BotAvatarPreset.fromRaw("compass"))
        assertEquals(BotAvatarPreset.Elephant, BotAvatarPreset.fromRaw("anvil"))
        assertEquals(BotAvatarPreset.Lamb, BotAvatarPreset.fromRaw("lamb"))
        assertEquals(BotAvatarPreset.Fox, BotAvatarPreset.fromRaw("unknown_future").resolvedAnimal)
        assertEquals("BotAvatar-fox", BotAvatarPreset.fromRaw("unknown_future").assetName)
    }

    @Test
    fun `round-trips unified BotGrant variants, explicit null hostId, and merging`() {
        val grants: List<BotGrant> = listOf(
            BotGrant.Project(hostId = null, hostName = "MyMac", path = "/Users/me/app", name = "app", level = BotGrantLevel.COMMANDS),
            BotGrant.Folder(hostId = "h-win", hostName = "Win", path = """C:\work\docs""", name = "docs", level = BotGrantLevel.WRITE),
            BotGrant.Computer(hostId = "h-linux", hostName = "BuildBox", level = BotGrantLevel.FULL),
            BotGrant.Ssh(serverId = "srv-1", name = "prod-api", level = BotSshGrantLevel.READ),
        )
        val encoded = ModelJson.encodeToString(grants)
        assertTrue(encoded.contains(""""hostId":null"""))
        val decoded = ModelJson.decodeFromString<List<BotGrant>>(encoded)
        assertEquals(grants, decoded)

        val merged = BotGrant.merging(
            grants,
            listOf(
                BotGrant.Project(hostId = null, hostName = "MyMac", path = "/Users/me/app", name = "app", level = BotGrantLevel.FULL),
                BotGrant.Ssh(serverId = "srv-1", name = "prod-api", level = BotSshGrantLevel.EXEC),
            ),
        )
        assertEquals(4, merged.size)
        assertTrue(merged[0].isFullAccess)
        val sshGrant = merged[3] as BotGrant.Ssh
        assertEquals(BotSshGrantLevel.EXEC, sshGrant.level)
        assertEquals("docs", merged[1].displayName)
    }

    @Test
    fun `refreshes group ceiling from channel and owner access`() {
        val key = "plugin:tg:bot"
        val channel = BotChatChannel(channelKey = key, chatId = "g")
        val group = BotChat(id = "g", kind = BotChatKind.CHANNEL, level = BotGrantLevel.FULL, channel = channel)
        val choices = listOf("default", "bypassPermissions").map { ConfigOption.Choice(it, it) }
        val samples = YuyuJson.parseToJsonElement(loadTestResourceText("bot-chat-ceilings.json")).jsonArray
        assertEquals(6, samples.size)
        for (sample in samples) {
            val name = sample.str("name")
            val readOnly = sample.bool("readOnly")!!
            val bot = YuyuJson.decodeFromJsonElement(BotView.serializer(), sample.obj("bot")!!)
            val ceiling = bot.chatCeiling(group)
            assertEquals(if (readOnly) BotGrantLevel.READ else BotGrantLevel.FULL, ceiling, name)
            assertEquals(ceiling, bot.effectiveChatLevel(group), name)
            assertEquals(BotGrantLevel.FULL, bot.chatCeiling(group.copy(channel = channel.copy(direct = true))), name)
            assertEquals(BotGrantLevel.FULL, bot.chatCeiling(BotChat(id = "u")), name)
            assertEquals(!readOnly, BotPermissionMode.isAllowed(bot.agentId, "bypassPermissions", ceiling), name)
            val shown = BotPermissionMode.resolveEmptyMode(
                bot.agentId, bot, group, choices, "bypassPermissions", null, "bypassPermissions",
            )
            assertEquals(if (readOnly) "default" else "bypassPermissions", shown, name)
            assertEquals(BotGrantLevel.FULL, bot.binding(key)?.maxLevel, name)
        }
    }

    @Test
    fun `computes chat levels, outside group ceilings, and idle eligibility`() {
        val bot = BotView(
            id = "b1",
            name = "Dev",
            handle = "dev",
            channels = mapOf(
                "plugin:feishu:chat" to BotChannelBinding(enabled = false, maxLevel = BotGrantLevel.WRITE),
            ),
            mainSessionId = "s-main",
            chats = listOf(
                BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "s-main", createdAt = 1.0, updatedAt = 2.0),
                BotChat(
                    id = "c-group",
                    kind = BotChatKind.CHANNEL,
                    sessionId = "s-grp",
                    title = "Release Group",
                    createdAt = 1.0,
                    updatedAt = 3.0,
                    level = BotGrantLevel.FULL,
                    channel = BotChatChannel(
                        channelKey = "plugin:feishu:chat",
                        chatId = "oc_123",
                        chatTitle = "Release Group",
                    ),
                ),
            ),
            chatLevel = BotGrantLevel.COMMANDS,
            lastWorkAt = 1_000.0,
            createdAt = 1_000.0,
        )

        val group = requireNotNull(bot.chat("c-group"))
        assertTrue(group.isOutsideGroup)
        assertEquals(BotGrantLevel.WRITE, bot.chatCeiling(group))
        assertEquals(BotGrantLevel.WRITE, bot.effectiveChatLevel(group))

        val main = requireNotNull(bot.chat("main"))
        assertEquals(BotGrantLevel.FULL, bot.chatCeiling(main))
        assertEquals(BotGrantLevel.COMMANDS, bot.effectiveChatLevel(main))

        val after31Days = 1_000.0 + 31.0 * 24.0 * 60.0 * 60.0 * 1000.0
        assertTrue(bot.isIdleEligible(now = after31Days, hasRoutine = false))
        assertFalse(bot.isIdleEligible(now = after31Days, hasRoutine = true))
        assertFalse(bot.isIdleEligible(now = after31Days, hasRoutine = false, isChannelDefault = true))
        assertFalse(bot.copy(idleDismissedAt = 2_000.0).isIdleEligible(now = after31Days, hasRoutine = false))
    }

    @Test
    fun `preserves channel binding and webhook maxLevel full without clamping`() {
        val binding = BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.FULL)
        assertEquals(BotGrantLevel.FULL, binding.maxLevel)

        val decodedBinding = ModelJson.decodeFromString<BotChannelBinding>(
            """{"enabled":true,"maxLevel":"full","replyLength":"summary"}""",
        )
        assertEquals(BotGrantLevel.FULL, decodedBinding.maxLevel)
        assertEquals("summary", decodedBinding.replyLength)

        val webhook = BotWebhook(id = "wh-1", name = "Sentry", instruction = "Triage", maxLevel = BotGrantLevel.FULL)
        assertEquals(BotGrantLevel.FULL, webhook.maxLevel)

        val inputJson = BotWebhookInput(
            name = "Sentry",
            maxLevel = BotGrantLevel.FULL,
            clearCallbackUrl = true,
            clearProject = true,
        ).toJsonObject()
        assertEquals("full", inputJson.str("maxLevel"))
        assertEquals(JsonNull, inputJson["callbackUrl"])
        assertEquals(JsonNull, inputJson["project"])
    }

    @Test
    fun `decodes all eight new bot v2 thread entries and extracts pending ThreadRequests`() {
        val entriesJson = listOf(
            """{"kind":"bot_target_access","id":"e1","botId":"b1","botName":"Dev","botHandle":"dev","hostId":null,"hostName":"Mac","platform":"darwin","online":true,"alreadyAuthorizedHost":false,"requestedProjectPath":"/repo","requestedProjectName":"repo","availableProjects":[],"existingProjects":[],"reason":"Run tests","level":"commands","expiresAt":999,"outcome":null,"after":null}""",
            """{"kind":"bot_ssh_access","id":"e2","botId":"b1","botName":"Dev","serverId":"s1","alias":"prod-1","endpoint":"root@10.0.0.1:22","production":true,"current":"read","level":"exec","reason":"Check logs","expiresAt":999,"outcome":null,"after":null}""",
            """{"kind":"bot_work_request","id":"e3","workSessionId":"ws1","workSessionTitle":"Fix auth","workAgentId":"claude-code","workHostId":null,"workHostName":"Mac","toolTitle":"Bash","toolKind":"execute","locations":[],"permission":{"requestId":"perm-1","options":[{"id":"opt-1","name":"Allow","kind":"allow_once"}]},"permissionResult":null,"after":null}""",
            """{"kind":"bot_channel_reply","id":"e4","botId":"b1","replyId":"r1","channelKey":"plugin:feishu:chat","channelTitle":"Feishu","chatTitle":"Dev Group","sendAs":"Dev Bot","body":"Fixed it.","state":"waiting","after":null}""",
            """{"kind":"bot_receipt","id":"e5","botId":"b1","jobs":[{"requestId":"req1","title":"Fix bug","agentId":"claude-code","targetHostId":null,"targetHostName":"Mac","projectPath":"/repo","projectName":"repo","branch":"fix/a","level":"commands","sessionId":"s1","status":"running"}],"after":null}""",
            """{"kind":"bot_notice","id":"e6","botId":"b1","requestId":"req2","sourceKind":"webhook","sourceLabel":"Sentry","senderLabel":"sentry-bot","asked":"Crash spike","job":{"requestId":"req2","title":"Investigate crash","agentId":"claude-code","targetHostId":null,"targetHostName":"Mac","projectPath":"/repo","projectName":"repo","branch":null,"sessionId":"s2","status":"queued"},"after":null}""",
            """{"kind":"bot_event","id":"e7","botId":"b1","botName":"Dev","event":"paused","at":12345,"after":null}""",
            """{"kind":"bot_delivery","id":"e8","botId":"b1","requestId":"req1","title":"Fix bug","projectName":"repo","projectPath":"/repo","targetHostId":null,"branch":"fix/a","sessionId":"s1","delivery":{"summary":"Added guard","checks":[{"name":"test","ok":true,"count":42}],"checksMs":1200,"rule":null,"steps":[],"base":"dev","added":18,"removed":4,"files":2,"reportedAt":5000},"after":null}""",
        )

        val entries = entriesJson.map { ThreadEntry.fromJson(parseObj(it)) }
        assertTrue(entries[0] is ThreadEntry.BotTargetAccess)
        assertTrue(entries[1] is ThreadEntry.BotSshAccess)
        assertTrue(entries[2] is ThreadEntry.BotWorkRequest)
        assertTrue(entries[3] is ThreadEntry.BotChannelReply)
        assertTrue(entries[4] is ThreadEntry.BotReceipt)
        assertTrue(entries[5] is ThreadEntry.BotNotice)
        assertTrue(entries[6] is ThreadEntry.BotEvent)
        assertTrue(entries[7] is ThreadEntry.BotDelivery)

        // All 5 interactive Bot v2 entries surface pending ThreadRequests when unresolved/awaiting.
        assertTrue(entries[0].toPendingRequest() is ThreadRequest.BotTargetAccess)
        assertTrue(entries[1].toPendingRequest() is ThreadRequest.BotSshAccess)
        assertTrue(entries[2].toPendingRequest() is ThreadRequest.BotWorkRequest)
        assertTrue(entries[3].toPendingRequest() is ThreadRequest.BotChannelReply)
        assertTrue(entries[7].toPendingRequest() is ThreadRequest.BotDelivery)
        // Informational entries never surface pending requests.
        assertNull(entries[4].toPendingRequest())
        assertNull(entries[5].toPendingRequest())
        assertNull(entries[6].toPendingRequest())

        // Settled target & SSH access outcomes decode cleanly and clear pending requests.
        val settledTarget = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e1-done","botId":"b1","hostName":"Mac","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/repo"],"level":"write"}}""",
            ),
        ) as ThreadEntry.BotTargetAccess
        assertNull(settledTarget.toPendingRequest())
        val targetOut = settledTarget.entry.outcome as BotTargetAccessOutcome.Allowed
        assertTrue(targetOut.permanent)
        assertEquals(BotGrantLevel.WRITE, targetOut.level)

        val settledSsh = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_ssh_access","id":"e2-done","botId":"b1","alias":"prod-1","outcome":{"decision":"allow_once","level":"exec"}}""",
            ),
        ) as ThreadEntry.BotSshAccess
        assertNull(settledSsh.toPendingRequest())
        val sshOut = settledSsh.entry.outcome as BotSshAccessOutcome.Allowed
        assertFalse(sshOut.permanent)
        assertEquals(BotSshGrantLevel.EXEC, sshOut.level)
    }

    @Test
    fun `encodes Bot MemoryScope, handles Bot memory proposals vs direct writes, and BotDelivery states`() {
        val scope = MemoryScope.Bot("bot-42")
        assertEquals("bot-42", scope.botId)
        assertNull(scope.project)
        assertEquals(
            buildJsonObject {
                put("layer", "bot")
                put("botId", "bot-42")
            },
            scope.toJson(),
        )

        val proposedBotMem = ThreadEntry.fromJson(
            parseObj("""{"kind":"memory","id":"m1","layer":"bot","action":"remember","title":"Release checklist","status":"proposed"}"""),
        ) as ThreadEntry.Memory
        assertEquals(MemoryWriteEntry.Layer.BOT, proposedBotMem.entry.layer)
        assertTrue(proposedBotMem.toPendingRequest() is ThreadRequest.MemoryProposal)

        val writtenBotMem = ThreadEntry.fromJson(
            parseObj("""{"kind":"memory","id":"m2","layer":"bot","action":"remember","title":"Direct fact","status":"written"}"""),
        ) as ThreadEntry.Memory
        assertEquals(MemoryWriteEntry.Layer.BOT, writtenBotMem.entry.layer)
        assertNull(writtenBotMem.toPendingRequest())

        val unfinished = BotDelivery(
            summary = "Halfway",
            rule = "Push and open PR",
            steps = listOf(BotDeliveryStep(kind = BotDeliveryStepKind.PUSH, state = BotDeliveryStepState.TODO)),
            stoppedAt = 1000.0,
            reportedAt = 900.0,
        )
        assertTrue(unfinished.isUnfinished)
        assertFalse(unfinished.awaitsChoice)
        assertFalse(unfinished.canHold)

        val needsPick = BotDelivery(summary = "Ready", rule = null, reportedAt = 900.0)
        assertTrue(needsPick.awaitsChoice)
        assertFalse(needsPick.isUnfinished)

        val autoRunning = BotDelivery(
            summary = "Pushing",
            rule = "Push & PR",
            steps = listOf(BotDeliveryStep(kind = BotDeliveryStepKind.PR, state = BotDeliveryStepState.RUNNING)),
            reportedAt = 900.0,
        )
        assertTrue(autoRunning.canHold)

        // Merged worktree kept open (merge: done, cleanedAt == null) must NOT await choice or look unfinished.
        val mergedKept = BotDelivery(
            summary = "Merged into dev",
            rule = null,
            steps = listOf(
                BotDeliveryStep(kind = BotDeliveryStepKind.MERGE, state = BotDeliveryStepState.DONE, into = "dev"),
                BotDeliveryStep(kind = BotDeliveryStepKind.CLEANUP, state = BotDeliveryStepState.TODO),
            ),
            stoppedAt = 1000.0,
            reportedAt = 900.0,
        )
        assertTrue(mergedKept.isMerged)
        assertFalse(mergedKept.awaitsChoice)
        assertFalse(mergedKept.isUnfinished)
        assertFalse(mergedKept.canHold)

        // Held merge with stoppedAt and only merge + cleanup remaining is not unfinished.
        val heldMerge = BotDelivery(
            summary = "Held before merge",
            rule = "Merge into dev",
            steps = listOf(
                BotDeliveryStep(kind = BotDeliveryStepKind.PUSH, state = BotDeliveryStepState.DONE),
                BotDeliveryStep(kind = BotDeliveryStepKind.MERGE, state = BotDeliveryStepState.TODO),
                BotDeliveryStep(kind = BotDeliveryStepKind.CLEANUP, state = BotDeliveryStepState.TODO),
            ),
            held = true,
            stoppedAt = 1000.0,
            reportedAt = 900.0,
        )
        assertFalse(heldMerge.isUnfinished)

        // Failed non-cleanup step is unfinished even before stoppedAt is set.
        val failedStep = BotDelivery(
            summary = "CI failed",
            rule = "Push and merge",
            steps = listOf(
                BotDeliveryStep(kind = BotDeliveryStepKind.PUSH, state = BotDeliveryStepState.DONE),
                BotDeliveryStep(kind = BotDeliveryStepKind.CI, state = BotDeliveryStepState.FAILED),
            ),
            reportedAt = 900.0,
        )
        assertTrue(failedStep.isUnfinished)
        assertEquals(true, failedStep.stuck?.failed)
        assertEquals(BotDeliveryStepKind.CI, failedStep.stuck?.step?.kind)

        // While the Bot's owning chat is triaging a stuck delivery, it must not wait for the user.
        val triagingPr = BotDelivery(
            summary = "CI failed on PR",
            rule = "Open PR and merge when CI passes",
            steps = listOf(
                BotDeliveryStep(kind = BotDeliveryStepKind.PUSH, state = BotDeliveryStepState.DONE),
                BotDeliveryStep(kind = BotDeliveryStepKind.PR, state = BotDeliveryStepState.DONE, pr = 13067),
                BotDeliveryStep(kind = BotDeliveryStepKind.CI, state = BotDeliveryStepState.FAILED),
                BotDeliveryStep(kind = BotDeliveryStepKind.MERGE, state = BotDeliveryStepState.TODO, into = "dev"),
            ),
            stoppedAt = 1000.0,
            triaging = true,
            reportedAt = 900.0,
        )
        assertTrue(triagingPr.hasPr)
        assertFalse(triagingPr.isUnfinished)
        assertFalse(triagingPr.waits)
        assertFalse(triagingPr.isPendingDecision)
        assertFalse(triagingPr.canHold)

        // Live botRequests overlay resolves stale entry snapshots so resolved deliveries clear from pending dock.
        val staleEntry = ThreadEntry.BotDelivery(
            BotDeliveryEntry(
                id = "bd-1",
                botId = "b1",
                requestId = "req-live",
                title = "Fix",
                projectName = "repo",
                delivery = needsPick,
            ),
        )
        assertTrue(staleEntry.toPendingRequest() is ThreadRequest.BotDelivery)
        assertNull(staleEntry.toPendingRequest { reqId -> if (reqId == "req-live") mergedKept else null })
    }

    @Test
    fun `a recorded PR does not decide how to recover a delivery`() {
        val failed = BotDelivery(
            summary = "Merge failed",
            choice = BotDeliveryChoice.MERGE,
            steps = listOf(
                BotDeliveryStep(kind = BotDeliveryStepKind.PUSH, state = BotDeliveryStepState.DONE),
                BotDeliveryStep(kind = BotDeliveryStepKind.PR, state = BotDeliveryStepState.DONE, pr = 42),
                BotDeliveryStep(kind = BotDeliveryStepKind.MERGE, state = BotDeliveryStepState.FAILED),
            ),
        )
        assertTrue(failed.hasPr)
        assertTrue(failed.canPushPr)
        // yuyu: the host reuses an open PR or replaces a closed one, even for an automatic delivery.
        assertTrue(failed.copy(choice = null).canPushPr)
        assertTrue(failed.copy(held = true).canPushPr)
        val running = BotDeliveryStep(kind = BotDeliveryStepKind.CI, state = BotDeliveryStepState.RUNNING)
        val ciFailed = failed.copy(
            choice = null,
            steps = failed.steps.dropLast(1) + running.copy(state = BotDeliveryStepState.FAILED),
        )
        assertTrue(ciFailed.hasPr && ciFailed.waits && ciFailed.canPushPr)
        assertTrue(ciFailed.copy(choice = BotDeliveryChoice.PUSH_PR).canPushPr)
        assertTrue(ciFailed.copy(steps = listOf(failed.steps[1].copy(state = BotDeliveryStepState.FAILED))).canPushPr)
        assertFalse(ciFailed.copy(steps = ciFailed.steps.dropLast(1)).canPushPr)
        for (state in listOf(BotDeliveryStepState.DONE, BotDeliveryStepState.RUNNING, BotDeliveryStepState.TODO)) {
            val steps = failed.steps.dropLast(1) + failed.steps.last().copy(state = state)
            assertFalse(failed.copy(steps = steps).canPushPr)
        }
        assertFalse(failed.copy(triaging = true).canPushPr)
        assertFalse(failed.copy(passedAt = 950.0).canPushPr)
        assertFalse(failed.copy(cleanedAt = 950.0).canPushPr)
        assertFalse(failed.copy(choice = BotDeliveryChoice.DISCARD).canPushPr)

        for (passedAt in listOf(null, 950.0)) {
            val quiet = ciFailed.copy(passedAt = passedAt, passedInChat = true)
            assertTrue(quiet.isPassed && quiet.canActAfterChat && quiet.canPushPr)
            assertFalse(quiet.waits || quiet.isPendingDecision || quiet.canHold)
            val inFlight = quiet.copy(steps = quiet.steps.dropLast(1) + running)
            assertFalse(inFlight.canPushPr)
            val stopped = inFlight.copy(stoppedAt = 960.0)
            assertTrue(stopped.canPushPr)
            assertFalse(stopped.waits || stopped.isPendingDecision || stopped.canHold)
            val reworked = stopped.copy(passedInChat = null, passedAt = 970.0)
            assertFalse(reworked.canPushPr || reworked.waits)
        }
    }

    @Test
    fun `a chat-only report can be retried without putting a stale delivery back in the dock`() {
        val raw = parseObj(
            """{"kind":"bot_delivery","id":"bd","botId":"b","requestId":"r",
                "delivery":{"summary":"Checking","passedInChat":true,"stoppedAt":960,"reportedAt":900,
                "steps":[{"kind":"pr","state":"done","pr":42},{"kind":"ci","state":"running"}]}}""",
        )
        val card = ThreadEntry.fromJson(raw) as ThreadEntry.BotDelivery
        val quiet = card.entry.delivery
        assertNull(quiet.passedAt)
        assertTrue(quiet.isPassed && quiet.canActAfterChat && quiet.canPushPr)
        assertNull(card.toPendingRequest())
        val stale = ThreadEntry.BotDelivery(card.entry.copy(delivery = quiet.copy(passedInChat = null)))
        assertNotNull(stale.toPendingRequest())
        assertNull(stale.toPendingRequest { quiet })
        assertFalse(quiet.copy(stoppedAt = null).canPushPr)
        assertTrue(quiet.copy(steps = emptyList()).canPushPr)
        val request = BotRequest(id = "r", botId = "b", status = BotRequestStatus.Delivered, delivery = quiet)
        assertFalse(isPendingBotWorktreeDelivery(request))
        assertFalse(request.awaitsDeliveryAction)
    }

    /** The cases every phone shares. The HarmonyOS kit's tests check them against the computer's rule. */
    @Test
    fun `waits for the user on the deliveries the computer counts`() {
        val cases = YuyuJson.parseToJsonElement(loadTestResourceText("bot-delivery-waits.json")).jsonArray
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val name = case.str("name")
            val waits = case.bool("waits")!!
            val delivery = YuyuJson.decodeFromJsonElement(BotDelivery.serializer(), case.obj("delivery")!!)
            val afterChat = case.bool("canActAfterChat") == true
            assertEquals(afterChat, delivery.canActAfterChat, name)
            assertEquals(waits || afterChat, delivery.canPushPr, name)
            if (delivery.canActAfterChat) {
                // yuyu: current hosts send only passedInChat. Transitional hosts also sent passedAt.
                assertTrue(delivery.copy(passedAt = null).canActAfterChat)
                assertTrue(delivery.copy(passedAt = 1000.0).canActAfterChat)
                assertFalse(delivery.copy(passedInChat = false).canActAfterChat)
                assertFalse(delivery.copy(empty = true).canActAfterChat)
                assertFalse(delivery.copy(choice = BotDeliveryChoice.DISCARD).canActAfterChat)
                assertFalse(delivery.copy(cleanedAt = 1100.0).canActAfterChat)
                assertFalse(delivery.copy(triaging = true).canActAfterChat)
                val merged = BotDeliveryStep(kind = BotDeliveryStepKind.MERGE, state = BotDeliveryStepState.DONE)
                assertFalse(delivery.copy(steps = delivery.steps + merged).canActAfterChat)
            }
            val request = BotRequest(
                id = "req-1",
                botId = "b1",
                title = "Fix the export",
                status = BotRequestStatus.Delivered,
                updatedAt = 1000.0,
                delivery = delivery,
            )
            assertEquals(waits, request.awaitsDeliveryAction, name)
            assertEquals(!waits, request.canArchive, name)
            val sections = BotTaskSections.build(listOf(request), nowMs = 1000.0)
            assertEquals(if (waits) 1 else 0, sections.needsYou.size, name)
            assertEquals(if (waits) 0 else 1, sections.todayDone.size, name)
            val card = ThreadEntry.BotDelivery(BotDeliveryEntry(id = "bd-1", requestId = "req-1", delivery = delivery))
            assertEquals(waits, card.toPendingRequest() != null, name)
            assertEquals(case.bool("pendingDecision"), isPendingBotWorktreeDelivery(request), name)
        }
    }

    @Test
    fun `resolves dynamic default chat and excludes channel chats`() {
        val channelChat = BotChat(
            id = "c-tg",
            kind = BotChatKind.CHANNEL,
            sessionId = "s-tg",
            title = "Telegram DM",
            archived = false,
            createdAt = 1.0,
            updatedAt = 99.0,
            channel = BotChatChannel(channelKey = "plugin:telegram:bot", chatId = "123", direct = true),
        )
        val userA = BotChat(id = "c-a", kind = BotChatKind.USER, sessionId = "s-a", title = "Release", createdAt = 1.0, updatedAt = 10.0)
        val userB = BotChat(id = "c-b", kind = BotChatKind.USER, sessionId = "s-b", title = "CI", createdAt = 2.0, updatedAt = 20.0)
        val archivedOld = BotChat(id = "main", kind = BotChatKind.USER, sessionId = "s-old", title = "Old", archived = true, createdAt = 0.0, updatedAt = 5.0)

        val bot = BotView(
            id = "b1",
            name = "Dev",
            handle = "dev",
            mainSessionId = "s-a",
            defaultChatId = "c-a",
            chats = listOf(channelChat, userB, userA, archivedOld),
        )
        assertEquals("c-a", bot.defaultChat?.id)
        assertTrue(bot.isDefaultChat(userA))
        assertTrue(bot.isDefaultChat("c-a"))
        assertFalse(bot.isDefaultChat(userB))
        assertFalse(channelChat.isDefaultCandidate)
        assertEquals("c-a", bot.allChats.first().id)

        val fallbackBot = BotView(
            id = "b1",
            name = "Dev",
            handle = "dev",
            mainSessionId = null,
            defaultChatId = null,
            chats = listOf(channelChat, userA, userB),
        )
        assertEquals("c-b", fallbackBot.defaultChat?.id)

        val allArchivedBot = BotView(
            id = "b1",
            name = "Dev",
            handle = "dev",
            mainSessionId = null,
            chats = listOf(archivedOld),
        )
        assertEquals(2, allArchivedBot.allChats.size)
        assertFalse(allArchivedBot.allChats.first().archived)
        assertNull(allArchivedBot.allChats.first().sessionId)
        assertNotEquals("main", allArchivedBot.allChats.first().id)
    }

    @Test
    fun `applies the full access ceiling to both Kimi auto and yolo`() {
        for (agent in listOf("kimi", "kimi~work")) {
            for (ceiling in BotGrantLevel.entries) {
                assertEquals(ceiling == BotGrantLevel.FULL, BotPermissionMode.isAllowed(agent, "auto", ceiling))
                assertEquals(ceiling == BotGrantLevel.FULL, BotPermissionMode.isAllowed(agent, "yolo", ceiling))
            }
            assertTrue(BotPermissionMode.isFullAccess("auto", agent, "Auto"))
            assertTrue(BotPermissionMode.isFullAccess("yolo", agent, "YOLO"))
        }
        assertTrue(BotPermissionMode.isAllowed("claude-code", "auto", BotGrantLevel.COMMANDS))
        assertFalse(BotPermissionMode.isAllowed("zcode", "yolo", BotGrantLevel.COMMANDS))
    }

    @Test
    fun `validates native permission modes against entry ceilings and picks default mode`() {
        assertTrue(BotPermissionMode.isAllowed("antigravity", "full-access", BotGrantLevel.FULL))
        assertFalse(BotPermissionMode.isAllowed("antigravity", "full-access", BotGrantLevel.COMMANDS))
        assertTrue(BotPermissionMode.isAllowed("antigravity", "auto", BotGrantLevel.COMMANDS))
        assertFalse(BotPermissionMode.isAllowed("antigravity", "auto", BotGrantLevel.WRITE))
        assertTrue(BotPermissionMode.isAllowed("antigravity", "accept-edits", BotGrantLevel.WRITE))
        assertFalse(BotPermissionMode.isAllowed("antigravity", "accept-edits", BotGrantLevel.READ))
        assertTrue(BotPermissionMode.isAllowed("antigravity", "default", BotGrantLevel.READ))
        assertTrue(BotPermissionMode.isAllowed("claude-code~work", "acceptEdits", BotGrantLevel.WRITE))
        assertFalse(BotPermissionMode.isAllowed("claude-code~work", "bypassPermissions", BotGrantLevel.COMMANDS))
        assertTrue(BotPermissionMode.isAllowed("codex", "agent", BotGrantLevel.COMMANDS))
        assertFalse(BotPermissionMode.isAllowed("codex", "agent-full-access", BotGrantLevel.COMMANDS))

        val choices = listOf(
            ConfigOption.Choice(value = "default", name = "Default"),
            ConfigOption.Choice(value = "accept-edits", name = "Accept edits"),
            ConfigOption.Choice(value = "auto", name = "Auto"),
            ConfigOption.Choice(value = "full-access", name = "Full access"),
        )
        assertEquals("auto", BotPermissionMode.defaultMode(choices, BotGrantLevel.COMMANDS))
        assertEquals("accept-edits", BotPermissionMode.defaultMode(choices, BotGrantLevel.WRITE))
        assertEquals("default", BotPermissionMode.defaultMode(choices, BotGrantLevel.READ))
        assertEquals("full-access", BotPermissionMode.defaultMode(choices, BotGrantLevel.FULL))

        val start = BotChatStart(agentId = "antigravity", model = "gemini-4-neon", effort = "high", mode = "full-access")
        val decoded = ModelJson.decodeFromString<BotChatStart>(ModelJson.encodeToString(start))
        assertEquals(start, decoded)
    }

    @Test
    fun `decodes Bots v2 host events and updates HostCache`() {
        val proposalsEvent = HostEventMessage.fromJson(
            parseObj("""{"type":"bot.memoryProposals","botId":"b1","proposals":[{"sessionId":"s1","entryId":"e1","title":"Use pnpm","description":"Always pnpm","createdAt":500}]}"""),
        ) as HostEventMessage.BotMemoryProposals
        assertEquals("b1", proposalsEvent.botId)
        assertEquals(1, proposalsEvent.proposals.size)
        assertEquals("s1:e1", proposalsEvent.proposals[0].id)

        val targetsEvent = HostEventMessage.fromJson(parseObj("""{"type":"bot.targetsChanged"}"""))
        assertEquals(HostEventMessage.BotTargetsChanged, targetsEvent)

        val onlineEvent = HostEventMessage.fromJson(
            parseObj("""{"type":"bot.hostOnline","hostId":"h2","hostName":"Linux","pendingCount":2,"botIds":["b1"]}"""),
        ) as HostEventMessage.BotHostOnline
        assertEquals("h2", onlineEvent.hostId)
        assertEquals(2, onlineEvent.pendingCount)
        assertEquals(listOf("b1"), onlineEvent.botIds)

        val sshEvent = HostEventMessage.fromJson(
            parseObj("""{"type":"sshVault.changed","snapshot":{"enabled":true,"servers":[{"id":"srv-1","alias":"prod","host":"10.0.0.1","port":2222,"username":"ops","tier":"production"},{"id":"srv-2","alias":"old","host":"10.0.0.2","deletedAt":100}]}}"""),
        ) as HostEventMessage.SshVaultChanged
        assertTrue(sshEvent.snapshot.enabled)
        assertEquals(1, sshEvent.snapshot.activeServers.size)
        assertEquals("ops@10.0.0.1:2222", sshEvent.snapshot.activeServers[0].endpoint)
        assertEquals(ManagedSshServer.Tier.PRODUCTION, sshEvent.snapshot.activeServers[0].tier)

        val cache = HostCache()
        cache.apply(proposalsEvent)
        assertEquals(1, cache.botMemoryProposals["b1"]?.size)
        cache.apply(HostEventMessage.BotRemoved("b1"))
        assertNull(cache.botMemoryProposals["b1"])
    }

    @Test
    fun `exercises all Bots v2, Managed SSH, binary spaceAdd and export, and approval RPCs`() = runTest {
        val botJson = """{"id":"b1","name":"Dev","handle":"dev","unread":false}"""
        val reqJson = """{"id":"r1","botId":"b1","title":"Fix","status":"running"}"""
        val zipBytes = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
        val zipBase64 = Base64.getEncoder().encodeToString(zipBytes)

        val channel = FixtureChannel()
            .respondJson("bots.get", botJson)
            .respondJson("bots.export", """{"fileName":"dev-bot.zip","bytes":"$zipBase64"}""")
            .respondOk("bots.moveHome")
            .respondJson("bots.dismissIdle", """{"dismissed":2}""")
            .respondJson("bots.resetMain", botJson)
            .respondJson("bots.uploadAvatar", botJson)
            .respondJson("bots.checkFolder", """{"ok":true,"path":"/tmp/logs","name":"logs"}""")
            .respondJson("bots.newChat", """{"chatId":"c2","bot":$botJson}""")
            .respondJson("bots.sendChat", """{"sessionId":"s2","bot":$botJson}""")
            .respondJson("bots.archiveChat", botJson)
            .respondJson("bots.restoreChat", botJson)
            .respondJson("bots.deleteChat", botJson)
            .respondJson("bots.renameChat", botJson)
            .respondJson("bots.setDefaultChat", botJson)
            .respondJson("bots.setChatLevel", botJson)
            .respondJson("bots.deliveryAction", reqJson)
            .respondJson("bots.moveRequest", reqJson)
            .respondJson("bots.moveToFront", reqJson)
            .respondJson("bots.copyAsMySession", """{"session":{"id":"s-copy","agentId":"claude-code","projectPath":"/repo","title":"Copy","status":"ready","createdAt":1,"updatedAt":2},"hostId":null}""")
            .respondJson("bots.spaceList", """{"botId":"b1","displayPath":"~/bots/dev","totalBytes":42,"notes":[{"name":"a.md","path":"notes/a.md","kind":"file","size":42}],"inbox":[],"temp":[]}""")
            .respondJson("bots.spaceAdd", """{"name":"spec.txt","path":"inbox/spec.txt","kind":"file","size":5}""")
            .respondJson("bots.workspaceList", """{"botId":"b1","displayPath":"~/bots/dev","currentPath":"","totalBytes":10,"entries":[]}""")
            .respondJson("bots.workspaceRead", """{"path":"notes/a.md","content":"hello","truncated":false,"size":5,"binary":false}""")
            .respondJson("bots.workspaceClean", """{"removed":3}""")
            .respondJson("bots.workspaceReveal", """{"ok":true}""")
            .respondJson("bots.memoryProposals", """[{"sessionId":"s1","entryId":"e1","title":"T","description":"D","createdAt":10}]""")
            .respondOk("bots.answerMemoryProposal")
            .respondJson("bots.channelBind", botJson)
            .respondJson("bots.channelConnect", botJson)
            .respondJson("bots.channelDisconnect", botJson)
            .respondOk("bots.channelOwnerUnbind")
            .respondOk("bots.channelGroupAnswer")
            .respondOk("bots.channelGroupRemove")
            .respondJson("bots.channelReplyAnswer", botJson)
            .respondJson("bots.channelTest", """{"ok":true,"label":"@dev_bot","conflict":false}""")
            .respondJson("bots.channelPairStart", """{"code":"654321","expiresAt":9999}""")
            .respondJson("bots.webhookCreate", """{"bot":$botJson,"webhookId":"wh-1","url":"https://wh.kettu.sh/wh-1","secret":"sec-1"}""")
            .respondJson("bots.webhookUpdate", botJson)
            .respondJson("bots.webhookRotate", """{"bot":$botJson,"webhookId":"wh-1","url":"https://wh.kettu.sh/wh-1","secret":"sec-2"}""")
            .respondJson("bots.webhookRemove", botJson)
            .respondJson("sshVault.get", """{"enabled":true,"servers":[{"id":"srv-1","alias":"prod","host":"10.0.0.1","port":22,"username":"root"}]}""")
            .respondOk("sessions.answerBotTargetAccess")
            .respondOk("sessions.answerBotSshAccess")

        val client = HostClient(channel)

        assertEquals("b1", client.bot("b1").id)

        val exported = client.exportBot("b1")
        assertEquals("dev-bot.zip", exported.fileName)
        assertArrayEquals(zipBytes, exported.bytes)

        client.moveBotHome("b1", "host-2")
        assertEquals(2, client.dismissIdleBots(listOf("b1", "b2")))
        assertEquals("b1", client.resetBotMain("b1").id)
        assertEquals("b1", client.uploadBotAvatar("b1", "image/png", "AAAA", BotAvatar.Crop(0.1, 0.2, 1.2)).id)
        assertEquals(BotCheckFolderResult.Ok("/tmp/logs", "logs"), client.checkBotFolder(null, "/tmp/logs"))
        assertEquals(JsonNull, channel.lastRequest?.params?.get("hostId"))

        assertEquals("c2", client.newBotChat("b1").chatId)
        assertEquals(
            "s2",
            client.sendBotChat("b1", "c2", "Hello", start = BotChatStart(agentId = "codex", mode = "agent")).sessionId,
        )
        assertEquals("agent", channel.lastRequest?.params?.obj("start")?.str("mode"))
        assertEquals("b1", client.archiveBotChat("b1", "c2").id)
        assertEquals("b1", client.restoreBotChat("b1", "c2").id)
        assertEquals("b1", client.deleteBotChat("b1", "c2").id)
        assertEquals("b1", client.renameBotChat("b1", "c2", "Renamed").id)
        assertEquals("b1", client.setBotDefaultChat("b1", "c2").id)
        assertEquals("b1", client.setBotChatLevel("b1", "c2", BotGrantLevel.WRITE).id)

        assertEquals("r1", client.botDeliveryAction("r1", BotDeliveryAction.CONTINUE).id)
        assertEquals("continue", channel.lastRequest?.params?.str("action"))
        assertEquals("r1", client.botDeliveryAction("r1", BotDeliveryAction.PUSH_PR).id)
        assertEquals("push_pr", channel.lastRequest?.params?.str("action"))
        assertEquals("r1", client.moveBotRequest("r1", null).id)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("hostId"))
        assertEquals("r1", client.moveBotRequestToFront("r1").id)
        assertEquals("s-copy", client.copyBotWorkAsMySession("s1").session.id)

        val space = client.botSpaceList("b1")
        assertEquals(1, space.totalFileCount)
        val payload = "hello".toByteArray()
        val added = client.botSpaceAdd("b1", "spec.txt", payload)
        assertEquals("inbox/spec.txt", added.path)
        assertArrayEquals(payload, channel.lastRequest?.binaryUploads?.get("bytes"))

        assertEquals("b1", client.botWorkspaceList("b1", "notes").botId)
        assertEquals("hello", client.botWorkspaceRead("b1", "notes/a.md").content)
        assertEquals(3, client.botWorkspaceClean("b1"))
        assertTrue(client.botWorkspaceReveal("b1"))
        assertEquals(1, client.botMemoryProposals("b1").size)
        client.answerBotMemoryProposal("b1", "s1", "e1", remember = true)
        assertEquals("remember", channel.lastRequest?.params?.str("decision"))
        client.answerBotMemoryProposal("b1", "s1", "e1", remember = true, digest = "reviewed")
        assertEquals("reviewed", channel.lastRequest?.params?.str("digest"))
        client.answerBotMemoryProposal("b1", "s1", "e1", remember = false, digest = "reviewed")
        assertEquals("skip", channel.lastRequest?.params?.str("decision"))
        assertNull(channel.lastRequest?.params?.get("digest"))

        client.bindBotChannel("b1", "plugin:tg:bot", BotChannelBindingPatch(maxLevel = BotGrantLevel.FULL, clearProject = true))
        assertEquals("full", channel.lastRequest?.params?.obj("binding")?.str("maxLevel"))
        assertEquals(JsonNull, channel.lastRequest?.params?.obj("binding")?.get("project"))

        client.connectBotChannel("b1", "plugin:tg:bot", mapOf("token" to "123:abc"))
        client.disconnectBotChannel("b1", "plugin:tg:bot")
        client.unbindBotChannelOwner("b1", "plugin:tg:bot", "owner-1")
        client.answerBotChannelGroup("b1", "plugin:tg:bot", "chat-1", join = true)
        client.removeBotChannelGroup("b1", "plugin:tg:bot", "chat-1")
        client.answerBotChannelReply("b1", "rep-1", sendToChannel = true, text = "Edited")
        assertEquals("send", channel.lastRequest?.params?.str("action"))
        assertEquals("Edited", channel.lastRequest?.params?.str("text"))

        assertTrue(client.testBotChannel("plugin:tg:bot", botId = "b1").ok)
        assertEquals("b1", channel.lastRequest?.params?.str("botId"))
        assertEquals("654321", client.startBotChannelPairing("plugin:tg:bot", botId = "b1").code)
        assertEquals("b1", channel.lastRequest?.params?.str("botId"))

        assertEquals("sec-1", client.createBotWebhook("b1", BotWebhookInput(name = "CI", instruction = "Run")).secret)
        assertEquals("b1", client.updateBotWebhook("b1", "wh-1", BotWebhookInput(enabled = false)).id)
        assertEquals("sec-2", client.rotateBotWebhook("b1", "wh-1").secret)
        assertEquals("b1", client.removeBotWebhook("b1", "wh-1").id)

        val vault = client.sshVault()
        assertTrue(vault.enabled)
        assertEquals("root@10.0.0.1", vault.activeServers.single().endpoint)

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_PERMANENT,
            projectMode = BotHostProjectMode.SELECTED_PROJECTS,
            projectPaths = listOf("/repo"),
            level = BotGrantLevel.COMMANDS,
        )
        assertEquals("allow_permanent", channel.lastRequest?.params?.str("decision"))
        assertEquals("commands", channel.lastRequest?.params?.str("level"))

        client.answerBotSshAccess(
            sessionId = "s1",
            entryId = "e2",
            decision = BotSshAccessDecision.ALLOW_ONCE,
            level = BotSshGrantLevel.EXEC,
        )
        assertEquals("allow_once", channel.lastRequest?.params?.str("decision"))
        assertEquals("exec", channel.lastRequest?.params?.str("level"))
    }

    @Test
    fun `degrades legacy host unknown_method gracefully for sshVault, spaceList, memoryProposals, and workspace RPCs`() = runTest {
        val channel = FixtureChannel()
            .fail("sshVault.get", "unknown_method")
            .fail("bots.spaceList", "unknown_method")
            .fail("bots.workspaceList", "unknown_method")
            .fail("bots.workspaceClean", "unknown_method")
            .fail("bots.workspaceReveal", "unknown_method")
            .fail("bots.memoryProposals", "unknown_method")
        val client = HostClient(channel)

        assertEquals(SshVaultSnapshot.EMPTY, client.sshVault())
        assertEquals(0, client.botSpaceList("b1").totalFileCount)
        assertEquals(0, client.botWorkspaceClean("b1"))
        assertFalse(client.botWorkspaceReveal("b1"))
        assertTrue(client.botMemoryProposals("b1").isEmpty())
    }

    @Test
    fun `serializes BotWebhookAuthMode, defaults legacy webhooks to signature, validates authHeader, and clears authHeader`() {
        val legacyWebhook = ModelJson.decodeFromString<BotWebhook>(
            """{"id":"wh-legacy","name":"CI","instruction":"Check","maxLevel":"read"}""",
        )
        assertEquals(BotWebhookAuthMode.SIGNATURE, legacyWebhook.authMode)
        assertNull(legacyWebhook.authHeader)

        val tokenWebhook = ModelJson.decodeFromString<BotWebhook>(
            """{"id":"wh-tok","name":"Codeup","instruction":"Review","maxLevel":"write","authMode":"token","authHeader":"X-Codeup-Token"}""",
        )
        assertEquals(BotWebhookAuthMode.TOKEN, tokenWebhook.authMode)
        assertEquals("x-codeup-token", tokenWebhook.authHeader)
        assertEquals(tokenWebhook, ModelJson.decodeFromString<BotWebhook>(ModelJson.encodeToString(tokenWebhook)))

        val noneWebhook = ModelJson.decodeFromString<BotWebhook>(
            """{"id":"wh-none","name":"Ping","instruction":"Ack","authMode":"none"}""",
        )
        assertEquals(BotWebhookAuthMode.NONE, noneWebhook.authMode)
        assertNull(noneWebhook.authHeader)

        assertEquals("x-gitlab-token", cleanBotWebhookAuthHeader("  X-Gitlab-Token  "))
        assertNull(cleanBotWebhookAuthHeader("   "))
        assertNull(cleanBotWebhookAuthHeader("X Bad Header"))
        assertNull(cleanBotWebhookAuthHeader("X:Colon"))
        val max64 = "x-" + "a".repeat(BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS - 2)
        assertEquals(max64, cleanBotWebhookAuthHeader(max64))
        assertNull(cleanBotWebhookAuthHeader(max64 + "z"))
        assertTrue(isValidBotWebhookAuthHeaderInput(""))
        assertTrue(isValidBotWebhookAuthHeaderInput("X-Codeup-Token"))
        assertFalse(isValidBotWebhookAuthHeaderInput("bad header!"))

        val tokenInput = BotWebhookInput(
            name = "Codeup",
            authMode = BotWebhookAuthMode.TOKEN,
            authHeader = "x-codeup-token",
        ).toJsonObject()
        assertEquals("token", tokenInput.str("authMode"))
        assertEquals("x-codeup-token", tokenInput.str("authHeader"))

        val clearHeaderInput = BotWebhookInput(
            authMode = BotWebhookAuthMode.SIGNATURE,
            clearAuthHeader = true,
        ).toJsonObject()
        assertEquals("signature", clearHeaderInput.str("authMode"))
        assertEquals(JsonNull, clearHeaderInput["authHeader"])
    }

    @Test
    fun `round-trips BotGrant McpTool and preserves it across project and SSH grant mutations`() {
        val mcpWithTs = BotGrant.McpTool(server = "github", tool = "create_issue", grantedAt = 1730000000L)
        val mcpNoTs = BotGrant.McpTool(server = "linear", tool = "list_issues", grantedAt = null)
        assertEquals("github · create_issue", mcpWithTs.displayName)
        assertFalse(mcpWithTs.isPlaceGrant)
        assertFalse(mcpWithTs.isFullAccess)

        val encodedWithTs = ModelJson.encodeToString<BotGrant>(mcpWithTs)
        assertTrue(encodedWithTs.contains(""""kind":"mcp_tool""""))
        assertTrue(encodedWithTs.contains(""""grantedAt":1730000000"""))
        assertEquals(mcpWithTs, ModelJson.decodeFromString<BotGrant>(encodedWithTs))

        val encodedNoTs = ModelJson.encodeToString<BotGrant>(mcpNoTs)
        assertFalse(encodedNoTs.contains("grantedAt"))
        assertEquals(mcpNoTs, ModelJson.decodeFromString<BotGrant>(encodedNoTs))

        val project = BotGrant.Project(hostId = null, hostName = "Mac", path = "/repo", name = "repo", level = BotGrantLevel.READ)
        val ssh = BotGrant.Ssh(serverId = "srv-1", name = "prod", level = BotSshGrantLevel.READ)
        assertTrue(project.isPlaceGrant)
        assertFalse(ssh.isPlaceGrant)

        val initial = listOf<BotGrant>(project, ssh, mcpWithTs)
        val afterUpdate = BotGrant.updating(initial, project.withLevel(BotGrantLevel.COMMANDS))
        assertEquals(listOf(project.copy(level = BotGrantLevel.COMMANDS), ssh, mcpWithTs), afterUpdate)

        val afterMerge = BotGrant.merging(afterUpdate, listOf(BotGrant.Computer(hostId = "h2", hostName = "Linux", level = BotGrantLevel.WRITE)))
        assertTrue(mcpWithTs in afterMerge)
        assertEquals(4, afterMerge.size)

        val afterRemoveProject = BotGrant.removing(afterMerge, project.id)
        assertTrue(mcpWithTs in afterRemoveProject)
        assertFalse(afterRemoveProject.any { it.id == project.id })

        val afterRevokeMcp = BotGrant.removing(afterRemoveProject, mcpWithTs.id)
        assertFalse(afterRevokeMcp.any { it is BotGrant.McpTool })
        assertEquals(2, afterRevokeMcp.size)

        assertEquals("__kettu_allow_bot_mcp__", KETTU_ALLOW_BOT_MCP_OPTION_ID)
        assertEquals("__kettu_allow_session__", KETTU_ALLOW_SESSION_OPTION_ID)
    }

    @Test
    fun `decodes registerProjectOnly, promotedProject, Routine botId, and sends registerProject wire param`() = runTest {
        val registerOnly = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e-reg","botId":"b1","botName":"Dev","hostId":null,"hostName":"Mac","requestedProjectPath":"/Users/me/notes","requestedProjectName":"notes","requestedFolder":true,"registerProjectOnly":true,"level":"commands","expiresAt":999,"outcome":null}""",
            ),
        ) as ThreadEntry.BotTargetAccess
        assertTrue(registerOnly.entry.registerProjectOnly)
        assertEquals(true, registerOnly.entry.requestedFolder)
        assertTrue(registerOnly.toPendingRequest() is ThreadRequest.BotTargetAccess)

        val promoted = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e-reg-done","botId":"b1","hostName":"Mac","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/Users/me/notes"],"level":"commands","promotedProject":true}}""",
            ),
        ) as ThreadEntry.BotTargetAccess
        assertNull(promoted.toPendingRequest())
        val outcome = promoted.entry.outcome as BotTargetAccessOutcome.Allowed
        assertTrue(outcome.promotedProject)
        assertTrue(outcome.permanent)

        val grantAsk = ModelJson.decodeFromString<BotGrantAsk>(
            """{"sessionId":"s1","entryId":"e-reg","projectName":"notes","hostName":"Mac","level":"commands","expiresAt":999,"registerProjectOnly":true}""",
        )
        assertTrue(grantAsk.registerProjectOnly)

        val routine = ModelJson.decodeFromString<Routine>(
            """{"id":"rt-1","name":"Daily triage","prompt":"Check issues","agentId":"claude-code","projectPath":"/repo","botId":"b1","trigger":{"kind":"schedule","schedule":{"kind":"cron","expression":"0 9 * * *"}},"scope":{"level":"read"},"enabled":true}""",
        )
        assertEquals("b1", routine.botId)

        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e-reg",
            decision = BotTargetAccessDecision.ALLOW_PERMANENT,
            level = BotGrantLevel.COMMANDS,
            registerProject = true,
        )
        assertEquals(true, channel.lastRequest?.params?.bool("registerProject"))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e-reg",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            level = BotGrantLevel.READ,
            registerProject = false,
        )
        assertFalse("registerProject" in (channel.lastRequest?.params ?: emptyMap()))
    }

    @Test
    fun `BotTaskSections todayCount leaves cancelled and repeated work out, matching the Tasks list`() {
        val zone = java.time.ZoneOffset.UTC
        val now = java.time.ZonedDateTime.of(2026, 12, 23, 15, 0, 0, 0, zone).toInstant().toEpochMilli().toDouble()
        val yesterday = now - 24.0 * 60.0 * 60.0 * 1000.0

        // Desktop #1237 example: one running, one delivered, one cancelled -> 2.
        val desktopExample = listOf(
            BotRequest(id = "works", botId = "b1", title = "Works", status = BotRequestStatus.Running, createdAt = now - 60_000.0, updatedAt = now, startedAt = now - 50_000.0),
            BotRequest(id = "done", botId = "b1", title = "Done", status = BotRequestStatus.Delivered, createdAt = now - 60_000.0, updatedAt = now, endedAt = now),
            BotRequest(id = "cancelled", botId = "b1", title = "Cancelled", status = BotRequestStatus.Cancelled, createdAt = now - 60_000.0, updatedAt = now, endedAt = now),
        )
        assertEquals(2, BotTaskSections.build(desktopExample, nowMs = now, zoneId = zone).todayCount(nowMs = now, zoneId = zone))

        // Two delivered and one cancelled today -> Today is 2, matching the two listed below.
        val twoDoneOneCancelled = listOf(
            BotRequest(id = "d1", botId = "b1", title = "Done 1", status = BotRequestStatus.Delivered, createdAt = now - 120_000.0, updatedAt = now - 60_000.0, endedAt = now - 60_000.0),
            BotRequest(id = "d2", botId = "b1", title = "Done 2", status = BotRequestStatus.Delivered, createdAt = now - 90_000.0, updatedAt = now - 30_000.0, endedAt = now - 30_000.0),
            BotRequest(id = "c1", botId = "b1", title = "Cancelled", status = BotRequestStatus.Cancelled, createdAt = now - 80_000.0, updatedAt = now - 10_000.0, endedAt = now - 10_000.0),
        )
        val sections = BotTaskSections.build(twoDoneOneCancelled, nowMs = now, zoneId = zone)
        assertEquals(2, sections.todayDone.size)
        assertEquals(2, sections.todayCount(nowMs = now, zoneId = zone))
        assertEquals(2, BotTaskSections.doneTodayCount(twoDoneOneCancelled, nowMs = now, zoneId = zone))

        // Yesterday's running work is excluded; yesterday's work delivered today counts; retries collapse;
        // archived delivered work leaves Tasks' Today count but stays in doneTodayCount.
        val mixed = listOf(
            BotRequest(id = "old-run", botId = "b1", title = "Old run", status = BotRequestStatus.Running, createdAt = yesterday, updatedAt = now, startedAt = yesterday),
            BotRequest(id = "old-done", botId = "b1", title = "Old done", status = BotRequestStatus.Delivered, createdAt = yesterday, updatedAt = now - 5_000.0, endedAt = now - 5_000.0),
            BotRequest(id = "retry-1", botId = "b1", title = "Retry 1", status = BotRequestStatus.Failed, createdAt = now - 40_000.0, updatedAt = now - 35_000.0, endedAt = now - 35_000.0, taskId = "t-retry", attempt = 1, supersededBy = "retry-2"),
            BotRequest(id = "retry-2", botId = "b1", title = "Retry 2", status = BotRequestStatus.Delivered, createdAt = now - 30_000.0, updatedAt = now - 20_000.0, endedAt = now - 20_000.0, taskId = "t-retry", attempt = 2),
            BotRequest(id = "archived", botId = "b1", title = "Archived", status = BotRequestStatus.Delivered, createdAt = now - 50_000.0, updatedAt = now - 45_000.0, endedAt = now - 45_000.0, archivedAt = now - 1_000.0),
        )
        assertEquals(2, BotTaskSections.build(mixed, nowMs = now, zoneId = zone).todayCount(nowMs = now, zoneId = zone))
        assertEquals(3, BotTaskSections.doneTodayCount(mixed, nowMs = now, zoneId = zone))
    }

    @Test
    fun `a delivery its session went back to work on asks for nothing`() {
        val push = BotDeliveryStep(kind = BotDeliveryStepKind.PUSH, state = BotDeliveryStepState.TODO)
        val waiting = listOf(
            BotDelivery(summary = "Ready", reportedAt = 1.0),
            BotDelivery(summary = "Checks only", rule = "Run the checks", reportedAt = 1.0),
            BotDelivery(summary = "Stopped", rule = "Push", steps = listOf(push), stoppedAt = 2.0, reportedAt = 1.0),
            BotDelivery(
                summary = "Failed",
                rule = "Push",
                steps = listOf(push.copy(state = BotDeliveryStepState.FAILED)),
                reportedAt = 1.0,
            ),
        )
        fun asks(delivery: BotDelivery) = ThreadEntry.BotDelivery(
            BotDeliveryEntry(id = "d", botId = "b", requestId = "r", delivery = delivery),
        ).toPendingRequest() != null

        for (delivery in waiting) {
            assertTrue(delivery.waits && delivery.isPendingDecision && asks(delivery), delivery.summary)
            val passed = delivery.copy(passedAt = 3.0)
            assertTrue(passed.isPassed, delivery.summary)
            assertFalse(passed.waits || passed.isPendingDecision || passed.canHold || asks(passed), delivery.summary)
            // What the session reports next is a delivery of its own again.
            assertTrue(delivery.copy(reportedAt = 4.0).waits, delivery.summary)
        }
        val held = BotDelivery(rule = "Merge", steps = listOf(push), held = true, reportedAt = 1.0)
        assertTrue(held.isHeld && held.isPendingDecision)
        assertFalse(held.canPushPr)
        assertFalse(held.copy(passedAt = 3.0).run { isHeld || isPendingDecision })
        // Steps under way deliver it by themselves.
        assertFalse(BotDelivery(steps = listOf(push), reportedAt = 1.0).waits)
    }

    @Test
    fun `decodes bot_channel_reply attached files with kind, size, and problem`() {
        val entry = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_channel_reply","id":"e-files","botId":"b1","replyId":"r9","channelKey":"plugin:feishu:chat","channelTitle":"Feishu","chatTitle":"Release Group","sendAs":"Release Bot","ask":{"senderLabel":"Alice","text":"Send the build artifacts"},"body":"Here are the files.","files":[{"name":".env","size":128,"kind":"file"},{"name":"chart.png","size":20480,"kind":"image"},{"name":"missing.zip","size":4096,"kind":"file","problem":"missing"},{"name":"report.pdf","size":1024,"kind":"file","problem":"unsupported"},{"name":"diff.patch","size":512,"kind":"file","problem":"changed"}],"state":"waiting","after":null}""",
            ),
        ) as ThreadEntry.BotChannelReply

        val files = entry.entry.files
        assertNotNull(files)
        assertEquals(5, files!!.size)
        assertEquals(".env", files[0].name)
        assertEquals(128L, files[0].size)
        assertEquals(BotChannelReplyEntry.FileKind.FILE, files[0].kind)
        assertNull(files[0].problem)
        assertTrue(files[0].canSend)

        assertEquals("chart.png", files[1].name)
        assertEquals(20480L, files[1].size)
        assertEquals(BotChannelReplyEntry.FileKind.IMAGE, files[1].kind)
        assertTrue(files[1].canSend)

        assertEquals(BotChannelReplyEntry.ReplyFile.Problem.MISSING, files[2].problem)
        assertFalse(files[2].canSend)
        assertEquals(BotChannelReplyEntry.ReplyFile.Problem.UNSUPPORTED, files[3].problem)
        assertEquals(BotChannelReplyEntry.ReplyFile.Problem.CHANGED, files[4].problem)
        assertEquals("Alice", entry.entry.ask?.senderLabel)
        assertEquals("Send the build artifacts", entry.entry.ask?.text)
    }

    @Test
    fun `decodes bot_target_access handoff payload cleanly`() {
        val longPrompt = "Please audit the billing migration and check every table. ".repeat(20)
        val entry = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e-ho","botId":"b1","botName":"Lead","botHandle":"lead","hostId":null,"hostName":"Mac","platform":"darwin","online":true,"alreadyAuthorizedHost":false,"requestedProjectPath":null,"requestedProjectName":null,"availableProjects":[],"existingProjects":[],"reason":"","level":"read","handoff":{"botId":"b2","name":"Security Bot","handle":"sec","text":"$longPrompt"},"expiresAt":999,"outcome":null,"after":null}""",
            ),
        ) as ThreadEntry.BotTargetAccess

        val ho = entry.entry.handoff
        assertNotNull(ho)
        assertEquals("b2", ho!!.botId)
        assertEquals("Security Bot", ho.name)
        assertEquals("sec", ho.handle)
        assertEquals(longPrompt, ho.text)
        assertEquals("Security Bot (@sec)", ho.targetLabel)
        assertTrue(entry.toPendingRequest() is ThreadRequest.BotTargetAccess)
    }

    @Test
    fun `decodes and round-trips incomplete registration outcome fields with strict fault tolerance`() {
        val archivedEntry = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e-inc-arch","botId":"b1","hostName":"Mac","registerProjectOnly":true,"level":"write","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/app"],"level":"write","registrationIncomplete":true,"registrationStatus":{"availableLevel":null,"archived":true}}}""",
            ),
        ) as ThreadEntry.BotTargetAccess
        val archivedOut = archivedEntry.entry.outcome as BotTargetAccessOutcome.Allowed
        assertTrue(archivedOut.registrationIncomplete)
        assertEquals(BotRegistrationStatus(availableLevel = null, archived = true), archivedOut.registrationStatus)
        val archivedRoundTrip = ModelJson.decodeFromString<BotTargetAccessOutcome>(
            ModelJson.encodeToString<BotTargetAccessOutcome>(archivedOut),
        ) as BotTargetAccessOutcome.Allowed
        assertEquals(archivedOut, archivedRoundTrip)

        val availableEntry = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e-inc-avail","botId":"b1","hostName":"Mac","registerProjectOnly":true,"level":"write","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/app"],"level":"write","registrationIncomplete":true,"registrationStatus":{"availableLevel":"commands"}}}""",
            ),
        ) as ThreadEntry.BotTargetAccess
        val availableOut = availableEntry.entry.outcome as BotTargetAccessOutcome.Allowed
        assertTrue(availableOut.registrationIncomplete)
        assertEquals(BotRegistrationStatus(availableLevel = BotGrantLevel.COMMANDS, archived = false), availableOut.registrationStatus)
        val availableRoundTrip = ModelJson.decodeFromString<BotTargetAccessOutcome>(
            ModelJson.encodeToString<BotTargetAccessOutcome>(availableOut),
        ) as BotTargetAccessOutcome.Allowed
        assertEquals(availableOut, availableRoundTrip)

        // Legacy host without registrationIncomplete / registrationStatus stays unaffected.
        val legacyEntry = ThreadEntry.fromJson(
            parseObj(
                """{"kind":"bot_target_access","id":"e-legacy","botId":"b1","hostName":"Mac","registerProjectOnly":true,"level":"write","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/app"],"level":"write"}}""",
            ),
        ) as ThreadEntry.BotTargetAccess
        val legacyOut = legacyEntry.entry.outcome as BotTargetAccessOutcome.Allowed
        assertFalse(legacyOut.registrationIncomplete)
        assertNull(legacyOut.registrationStatus)

        // Malformed field types never drop the card and fall back to absent.
        for (badFlag in listOf("\"true\"", "1", "null", "{}", "[]", "false")) {
            val bad = ThreadEntry.fromJson(
                parseObj(
                    """{"kind":"bot_target_access","id":"e-bad-flag","botId":"b1","hostName":"Mac","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/app"],"level":"write","registrationIncomplete":$badFlag,"registrationStatus":{"availableLevel":"read"}}}""",
                ),
            )
            assertTrue(bad is ThreadEntry.BotTargetAccess, "Card dropped for registrationIncomplete=$badFlag")
            val out = (bad as ThreadEntry.BotTargetAccess).entry.outcome as BotTargetAccessOutcome.Allowed
            assertFalse(out.registrationIncomplete)
            assertNull(out.registrationStatus)
        }
        for (badStatus in listOf("\"bad\"", "123", "null", "[]", "{}", """{"availableLevel":"admin"}""", """{"availableLevel":123}""", """{"availableLevel":null,"archived":"true"}""", """{"availableLevel":null,"archived":1}""")) {
            val bad = ThreadEntry.fromJson(
                parseObj(
                    """{"kind":"bot_target_access","id":"e-bad-status","botId":"b1","hostName":"Mac","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/app"],"level":"write","registrationIncomplete":true,"registrationStatus":$badStatus}}""",
                ),
            )
            assertTrue(bad is ThreadEntry.BotTargetAccess, "Card dropped for registrationStatus=$badStatus")
            val out = (bad as ThreadEntry.BotTargetAccess).entry.outcome as BotTargetAccessOutcome.Allowed
            assertTrue(out.registrationIncomplete)
            assertNull(out.registrationStatus)
        }
    }

    @Test
    fun `BotPermissionMode resolves empty chat startMode pins ceilings and settings confirmation`() {
        val claudeChoices = listOf(
            ConfigOption.Choice("default", "Ask"),
            ConfigOption.Choice("acceptEdits", "Accept edits"),
            ConfigOption.Choice("auto", "Auto"),
            ConfigOption.Choice("bypassPermissions", "Full access"),
        )
        val claudeNoFullChoices = claudeChoices.filterNot { it.value == "bypassPermissions" }
        val codexChoices = listOf(
            ConfigOption.Choice("read-only", "Read only"),
            ConfigOption.Choice("workspace-write", "Workspace write"),
            ConfigOption.Choice("agent", "Agent"),
            ConfigOption.Choice("agent-full-access", "Full access"),
        )
        val kimiChoices = listOf(
            ConfigOption.Choice("default", "Default"),
            ConfigOption.Choice("auto", "Auto"),
            ConfigOption.Choice("yolo", "YOLO"),
        )

        val mainChat = BotChat(id = "main", kind = BotChatKind.MAIN)
        val userChat = BotChat(id = "u1", kind = BotChatKind.USER)
        val pinnedChat = BotChat(id = "u2", kind = BotChatKind.USER, level = BotGrantLevel.WRITE)
        val channelDm = BotChat(
            id = "c-dm",
            kind = BotChatKind.CHANNEL,
            channel = BotChatChannel(channelKey = "plugin:tg:bot", chatId = "dm-1", direct = true),
        )
        val outsideGroup = BotChat(
            id = "c-grp",
            kind = BotChatKind.CHANNEL,
            channel = BotChatChannel(channelKey = "plugin:tg:bot", chatId = "grp-1"),
        )

        val unpinnedBot = BotView(
            id = "b1",
            name = "Dev",
            handle = "dev",
            agentId = "claude-code",
            channels = mapOf("plugin:tg:bot" to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.WRITE)),
            chatLevel = null,
        )
        val readBot = BotView(
            id = "b2",
            name = "Reader",
            handle = "reader",
            agentId = "claude-code",
            chatLevel = BotGrantLevel.READ,
        )

        assertTrue(BotPermissionMode.shouldInheritAgentStartMode(unpinnedBot, mainChat))
        assertTrue(BotPermissionMode.shouldInheritAgentStartMode(unpinnedBot, userChat))
        assertTrue(BotPermissionMode.shouldInheritAgentStartMode(unpinnedBot, null))
        assertFalse(BotPermissionMode.shouldInheritAgentStartMode(readBot, mainChat))
        assertFalse(BotPermissionMode.shouldInheritAgentStartMode(unpinnedBot, pinnedChat))
        assertFalse(BotPermissionMode.shouldInheritAgentStartMode(unpinnedBot, channelDm))
        assertFalse(BotPermissionMode.shouldInheritAgentStartMode(unpinnedBot, outsideGroup))

        // Unpinned personal chat inherits agentStartMode (full access, ask, and cross-agent full-access alias).
        assertEquals(
            "bypassPermissions",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, mainChat, claudeChoices, null, "bypassPermissions", "default",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, userChat, claudeChoices, null, "default", "auto",
            ),
        )
        assertEquals(
            "bypassPermissions",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, mainChat, claudeChoices, null, "full-access", "default",
            ),
        )

        // Pinned Bot level or pinned chat level overrides agentStartMode.
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", readBot, mainChat, claudeChoices, null, "bypassPermissions", "auto",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, pinnedChat, claudeChoices, null, "bypassPermissions", "default",
            ),
        )

        // Outside groups and channel DMs never inherit agentStartMode; outside groups cap at entry ceiling.
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, outsideGroup, claudeChoices, null, "bypassPermissions", "default",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, outsideGroup, claudeChoices, "bypassPermissions", "bypassPermissions", "default",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, channelDm, claudeChoices, null, "bypassPermissions", "default",
            ),
        )

        // Switching agent uses that agent's startMode.
        assertEquals(
            "agent-full-access",
            BotPermissionMode.resolveEmptyMode(
                "codex", unpinnedBot, mainChat, codexChoices, null, "agent-full-access", "workspace-write",
            ),
        )
        assertEquals(
            "read-only",
            BotPermissionMode.resolveEmptyMode(
                "codex", unpinnedBot, mainChat, codexChoices, null, "read-only", "agent",
            ),
        )

        // Full-access startMode clamps to highest non-full mode when Full access is not offered;
        // unrecognized, empty, or absent startMode falls back to the host-gated asking mode.
        assertEquals(
            "auto",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, mainChat, claudeNoFullChoices, null, "bypassPermissions", "default",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, mainChat, claudeChoices, null, "unknown-mode", "auto",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, mainChat, claudeChoices, null, "   ", "auto",
            ),
        )
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "claude-code", unpinnedBot, mainChat, claudeChoices, null, null, "auto",
            ),
        )

        // Kimi keeps host-reported value until explicitly picked.
        assertEquals(
            "default",
            BotPermissionMode.resolveEmptyMode(
                "kimi~work", unpinnedBot, mainChat, kimiChoices, null, null, "default",
            ),
        )
        assertEquals(
            "auto",
            BotPermissionMode.resolveEmptyMode(
                "kimi~work", unpinnedBot, mainChat, kimiChoices, "auto", null, "default",
            ),
        )

        // Bot settings chat level selection policy.
        fun agentOpts(agentId: String, modeValue: String, choices: List<ConfigOption.Choice>, startMode: String?) =
            AgentOptions(
                agentId = agentId,
                config = listOf(
                    ConfigOption(
                        id = "mode",
                        name = "Mode",
                        category = ConfigOption.Category.MODE,
                        type = "select",
                        value = ConfigValue.Text(modeValue),
                        choices = choices,
                    ),
                ),
                startMode = startMode,
            )

        val claudeFullOpts = agentOpts("claude-code", "default", claudeChoices, "bypassPermissions")
        val claudeAskOpts = agentOpts("claude-code", "default", claudeChoices, "default")
        val kimiAutoOpts = agentOpts("kimi~work", "auto", kimiChoices, null)

        // Unloaded options disable Follow agent default.
        assertEquals(
            BotChatLevelSelectionAction.Ignore,
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "claude-code", null),
        )

        // Switching from non-full to Follow when agent default is Full access requires confirmation.
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.COMMANDS, null, "claude-code", claudeFullOpts),
        )
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "kimi~work", kimiAutoOpts),
        )

        // Switching to Follow when agent default is not Full access (or from Full) applies immediately.
        assertEquals(
            BotChatLevelSelectionAction.Apply(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.COMMANDS, null, "claude-code", claudeAskOpts),
        )
        assertEquals(
            BotChatLevelSelectionAction.Apply(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.FULL, null, "claude-code", claudeFullOpts),
        )

        // Selecting Full access from Follow always requires confirmation (even if agent default is Full or unloaded).
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(chatLevel = BotGrantLevel.FULL)),
            BotPermissionMode.chatLevelSelectionAction(null, BotGrantLevel.FULL, "claude-code", claudeAskOpts),
        )
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(chatLevel = BotGrantLevel.FULL)),
            BotPermissionMode.chatLevelSelectionAction(null, BotGrantLevel.FULL, "claude-code", null),
        )
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(chatLevel = BotGrantLevel.FULL)),
            BotPermissionMode.chatLevelSelectionAction(null, BotGrantLevel.FULL, "claude-code", claudeFullOpts),
        )
        assertEquals(
            BotChatLevelSelectionAction.Ignore,
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.FULL, BotGrantLevel.FULL, "claude-code", claudeFullOpts),
        )
        assertEquals(
            BotChatLevelSelectionAction.Ignore,
            BotPermissionMode.chatLevelSelectionAction(null, null, "claude-code", claudeAskOpts),
        )

        // Host full-access aliases (always-approve / always_approve) require confirmation when Full access is offered.
        val claudeAlwaysApprove = agentOpts("claude-code", "default", claudeChoices, "always-approve")
        val claudeAlwaysApproveUnderscore = agentOpts("claude-code", "default", claudeChoices, "always_approve")
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "claude-code", claudeAlwaysApprove),
        )
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(
                BotGrantLevel.READ, null, "claude-code", claudeAlwaysApproveUnderscore,
            ),
        )

        // Recognized non-full alias (codex ask -> read-only) applies directly.
        val codexAskOpts = agentOpts("codex", "agent", codexChoices, "ask")
        assertEquals(
            BotChatLevelSelectionAction.Apply(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "codex", codexAskOpts),
        )

        // When Full access is not offered in choices, ranked full-access startMode clamps down and does not confirm.
        val codexNoFullChoices = codexChoices.filter { it.value != "agent-full-access" }
        val codexClampedOpts = agentOpts("codex", "read-only", codexNoFullChoices, "agent-full-access")
        assertEquals(
            BotChatLevelSelectionAction.Apply(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "codex", codexClampedOpts),
        )

        // Unlisted & unrecognized startMode is treated conservatively as possibly Full access.
        val claudeMysteryOpts = agentOpts("claude-code", "default", claudeChoices, "mystery-mode")
        val claudeFullWordMystery = agentOpts("claude-code", "default", claudeChoices, "careful-full-check")
        val opencodeChoices = listOf(ConfigOption.Choice("plan", "Plan"), ConfigOption.Choice("build", "Build"))
        val opencodeMysteryOpts = agentOpts("opencode", "build", opencodeChoices, "custom-unknown")
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "claude-code", claudeMysteryOpts),
        )
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "claude-code", claudeFullWordMystery),
        )
        assertEquals(
            BotChatLevelSelectionAction.ConfirmFullAccess(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "opencode", opencodeMysteryOpts),
        )

        // Listed mode whose name merely contains "full" is not guessed as Full access.
        val customListedChoices = claudeChoices + ConfigOption.Choice("helpful-full-review", "Careful full review")
        val listedFullWordOpts = agentOpts("claude-code", "default", customListedChoices, "helpful-full-review")
        assertEquals(
            BotChatLevelSelectionAction.Apply(BotChanges(clearChatLevel = true)),
            BotPermissionMode.chatLevelSelectionAction(BotGrantLevel.READ, null, "claude-code", listedFullWordOpts),
        )
    }

    @Test
    fun `matches every row in shared bot-empty-modes fixture`() {
        fun parseLevel(raw: String?): BotGrantLevel? = when (raw) {
            null -> null
            "read" -> BotGrantLevel.READ
            "write" -> BotGrantLevel.WRITE
            "commands" -> BotGrantLevel.COMMANDS
            "full" -> BotGrantLevel.FULL
            else -> error("Unknown BotGrantLevel: $raw")
        }

        val text = BotTypesV2Test::class.java.getResourceAsStream("/bot-empty-modes.json")
            ?.bufferedReader()
            ?.use { it.readText() }
            ?: listOf(
                File("../../src/shared/yuyu/bot-empty-modes.json"),
                File("../../../src/shared/yuyu/bot-empty-modes.json"),
            ).firstOrNull { it.isFile }?.readText()
            ?: error("bot-empty-modes.json fixture not found")

        val cases = ModelJson.parseToJsonElement(text).jsonObject.getValue("cases").jsonArray
        assertTrue(cases.size > 150)

        for (elem in cases) {
            val row = elem.jsonObject
            val name = row.getValue("name").jsonPrimitive.content
            val agentId = row.getValue("agentId").jsonPrimitive.content
            val choices = row.getValue("choices").jsonArray.map {
                val value = it.jsonPrimitive.content
                ConfigOption.Choice(value, value)
            }
            val fallbackValue = row.getValue("fallbackValue").jsonPrimitive.content
            val startMode = row["startMode"]?.jsonPrimitive?.contentOrNull
            val botLevel = parseLevel(row["botChatLevel"]?.jsonPrimitive?.contentOrNull)
            val chatLevel = parseLevel(row["chatLevel"]?.jsonPrimitive?.contentOrNull)
            val chatKind = row.getValue("chatKind").jsonPrimitive.content
            val channelDirect = row["channelDirect"]?.jsonPrimitive?.booleanOrNull
            val channelMaxLevel = parseLevel(row["channelMaxLevel"]?.jsonPrimitive?.contentOrNull)
            val explicitMode = row["explicitMode"]?.jsonPrimitive?.contentOrNull
            val expected = row.getValue("expected").jsonPrimitive.content
            val olderHost = row["olderHost"]?.jsonPrimitive?.contentOrNull

            val bot = BotView(
                id = "b1",
                name = "Bot",
                handle = "bot",
                agentId = agentId,
                channels = channelMaxLevel?.let {
                    mapOf("plugin:tg:bot" to BotChannelBinding(enabled = true, maxLevel = it))
                },
                chatLevel = botLevel,
            )
            val chat: BotChat? = when (chatKind) {
                "none" -> null
                "main" -> BotChat(id = "c1", kind = BotChatKind.MAIN, level = chatLevel)
                "user" -> BotChat(id = "c1", kind = BotChatKind.USER, level = chatLevel)
                "channel" -> BotChat(
                    id = "c1",
                    kind = BotChatKind.CHANNEL,
                    level = chatLevel,
                    channel = BotChatChannel(
                        channelKey = "plugin:tg:bot",
                        chatId = "chat-1",
                        direct = if (channelDirect == true) true else null,
                    ),
                )
                else -> error("Unknown chatKind: $chatKind")
            }

            val checks = listOf(
                null to expected,
                "0.2.19" to expected,
                "0.2.17" to (olderHost ?: expected),
                "0.2.18" to (olderHost ?: expected),
            )
            for ((version, want) in checks) {
                val actual = BotPermissionMode.resolveEmptyMode(
                    agentId = agentId,
                    bot = bot,
                    chat = chat,
                    choices = choices,
                    explicitMode = explicitMode,
                    agentStartMode = startMode,
                    fallbackValue = fallbackValue,
                    hostVersion = version,
                )
                assertEquals(want, actual, "$name (host=${version ?: "null"})")
            }
        }
    }

    @Test
    fun `droid ceilings and non-full auto-high match host`() {
        assertFalse(BotPermissionMode.isFullAccess("auto-high", agentId = "droid"))
        assertFalse(BotPermissionMode.isExactFullAccess("auto-high", agentId = "droid"))
        assertEquals("full-access", BotPermissionMode.normalizeModeAlias("droid", "full-access"))
        assertEquals("auto-high", BotPermissionMode.normalizeModeAlias("droid", "auto"))
        assertTrue(BotPermissionMode.isAllowed("droid", "spec", BotGrantLevel.READ))
        assertTrue(BotPermissionMode.isAllowed("droid", "normal", BotGrantLevel.READ))
        assertFalse(BotPermissionMode.isAllowed("droid", "auto-low", BotGrantLevel.READ))
        assertTrue(BotPermissionMode.isAllowed("droid", "auto-low", BotGrantLevel.WRITE))
        assertTrue(BotPermissionMode.isAllowed("droid", "auto-medium", BotGrantLevel.WRITE))
        assertFalse(BotPermissionMode.isAllowed("droid", "auto-high", BotGrantLevel.WRITE))
        assertTrue(BotPermissionMode.isAllowed("droid", "auto-high", BotGrantLevel.COMMANDS))
        assertFalse(BotPermissionMode.isAllowed("droid", "full-access", BotGrantLevel.COMMANDS))

        // Hosts before 0.2.19 do not rank droid, so only their unranked rule applies.
        for (oldVersion in listOf("0.2.17", "0.2.18")) {
            assertFalse(BotPermissionMode.isAllowed("droid", "spec", BotGrantLevel.READ, oldVersion))
            assertFalse(BotPermissionMode.isAllowed("droid", "normal", BotGrantLevel.READ, oldVersion))
            assertFalse(BotPermissionMode.isAllowed("droid", "auto-low", BotGrantLevel.READ, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("droid", "auto-low", BotGrantLevel.WRITE, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("droid", "auto-medium", BotGrantLevel.WRITE, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("droid", "auto-high", BotGrantLevel.WRITE, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("droid", "auto-high", BotGrantLevel.COMMANDS, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("doubao", "default", BotGrantLevel.READ, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("doubao", "plan", BotGrantLevel.READ, oldVersion))
            assertFalse(BotPermissionMode.isAllowed("doubao", "auto", BotGrantLevel.READ, oldVersion))
            assertTrue(BotPermissionMode.isAllowed("grok", "plan", BotGrantLevel.READ, oldVersion))
        }
        assertTrue(BotPermissionMode.isAllowed("droid", "spec", BotGrantLevel.READ, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("droid", "normal", BotGrantLevel.READ, "0.2.19"))
        assertFalse(BotPermissionMode.isAllowed("droid", "auto-low", BotGrantLevel.READ, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("droid", "auto-low", BotGrantLevel.WRITE, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("droid", "auto-medium", BotGrantLevel.WRITE, "0.2.19"))
        assertFalse(BotPermissionMode.isAllowed("droid", "auto-high", BotGrantLevel.WRITE, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("droid", "auto-high", BotGrantLevel.COMMANDS, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("doubao", "default", BotGrantLevel.READ, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("doubao", "plan", BotGrantLevel.READ, "0.2.19"))
        assertFalse(BotPermissionMode.isAllowed("doubao", "auto", BotGrantLevel.READ, "0.2.19"))
        assertTrue(BotPermissionMode.isAllowed("grok", "plan", BotGrantLevel.READ, "0.2.19"))
    }

    @Test
    fun `BotChannelView decodes replyReview leniently and computes defaultReplyMode`() {
        fun decode(extra: String): BotChannelView = ModelJson.decodeFromString(
            """{"channelKey":"plugin:demo:main","pluginId":"demo","channelId":"main"$extra}""",
        )

        val autoChannel = decode(""","replyReview":false""")
        assertEquals(false, autoChannel.replyReview)
        assertEquals(BotChannelReplyModes.AUTO, autoChannel.defaultReplyMode)

        val reviewChannel = decode(""","replyReview":true""")
        assertEquals(true, reviewChannel.replyReview)
        assertEquals(BotChannelReplyModes.REVIEW_FIRST, reviewChannel.defaultReplyMode)

        val omittedChannel = decode("")
        assertNull(omittedChannel.replyReview)
        assertEquals(BotChannelReplyModes.REVIEW_FIRST, omittedChannel.defaultReplyMode)

        for (bad in listOf("null", "\"false\"", "\"true\"", "0", "1", "{}", "[]")) {
            val badChannel = decode(""","replyReview":$bad""")
            assertNull(badChannel.replyReview, "Expected null replyReview for $bad")
            assertEquals(
                BotChannelReplyModes.REVIEW_FIRST,
                badChannel.defaultReplyMode,
                "Expected review_first for $bad",
            )
        }

        // Explicit binding choice overrides channel default in both directions.
        val explicitReview = BotChannelBinding(enabled = true, replyMode = BotChannelReplyModes.REVIEW_FIRST)
        assertEquals(BotChannelReplyModes.REVIEW_FIRST, explicitReview.replyMode ?: autoChannel.defaultReplyMode)
        val explicitKettuOnly = BotChannelBinding(enabled = true, replyMode = BotChannelReplyModes.KETTU_ONLY)
        assertEquals(BotChannelReplyModes.KETTU_ONLY, explicitKettuOnly.replyMode ?: autoChannel.defaultReplyMode)
        val explicitAuto = BotChannelBinding(enabled = true, replyMode = BotChannelReplyModes.AUTO)
        assertEquals(BotChannelReplyModes.AUTO, explicitAuto.replyMode ?: reviewChannel.defaultReplyMode)
        val unset = BotChannelBinding(enabled = true, replyMode = null)
        assertEquals(BotChannelReplyModes.AUTO, unset.replyMode ?: autoChannel.defaultReplyMode)
        assertEquals(BotChannelReplyModes.REVIEW_FIRST, unset.replyMode ?: reviewChannel.defaultReplyMode)
    }

    @Test
    fun `BotPermissionCapInfo only blocks dispatch when paused and not at daily limit`() {
        val limited = BotView(
            id = "b-limit",
            name = "Dev",
            limits = BotLimits(maxConcurrent = 2, maxDaily = 20, timeLimitMinutes = 30),
            paused = false,
            todayCount = 20,
        )
        val limitCap = BotPermissionCapInfo(limited)
        assertTrue(limitCap.isDailyLimitReached)
        assertEquals(0, limitCap.remainingDailyDispatches)
        assertNull(limitCap.dispatchBlocker)
        assertTrue(limitCap.canDispatch)

        val paused = BotView(
            id = "b-paused",
            name = "Dev",
            limits = BotLimits(maxDaily = 20),
            paused = true,
            todayCount = 0,
        )
        val pausedCap = BotPermissionCapInfo(paused)
        assertEquals(BotPermissionCapInfo.DispatchBlocker.Paused, pausedCap.dispatchBlocker)
        assertFalse(pausedCap.canDispatch)
    }

    @Test
    fun `BotChannelView takesPrivateChats matches desktop rule`() {
        val conn = BotChannelConnectionView(id = "c1", botId = "b1", active = true, state = BotChannelConnectionState.CONNECTED)
        val otherConn = BotChannelConnectionView(id = "c2", botId = "other", active = true, state = BotChannelConnectionState.CONNECTED)

        val directOneToOne = BotChannelView(
            channelKey = "plugin:tg:bot",
            pluginId = "tg",
            channelId = "bot",
            capabilities = BotChannelCapabilities(direct = true, group = true),
            mode = BotChannelMode.CONNECTIONS,
            connections = listOf(conn),
        )
        assertTrue(directOneToOne.takesPrivateChats("b1"))
        assertFalse(directOneToOne.takesPrivateChats("missing"))

        val inferredConnections = directOneToOne.copy(
            mode = null,
            connection = BotChannelConnectionSpec(),
        )
        assertTrue(inferredConnections.takesPrivateChats("b1"))

        assertFalse(directOneToOne.copy(capabilities = BotChannelCapabilities(direct = false, group = true)).takesPrivateChats("b1"))
        assertFalse(directOneToOne.copy(capabilities = BotChannelCapabilities(direct = null, group = true)).takesPrivateChats("b1"))
        assertFalse(directOneToOne.copy(connections = listOf(otherConn)).takesPrivateChats("b1"))
        assertFalse(directOneToOne.copy(connections = emptyList()).takesPrivateChats("b1"))
        assertFalse(directOneToOne.copy(mode = BotChannelMode.SHARED).takesPrivateChats("b1"))
    }

    @Test
    fun `BotChannelBinding decodes access tolerantly and preserves it across round-trip`() {
        val withAccess = ModelJson.decodeFromString<BotChannelBinding>(
            """{"enabled":true,"replyMode":"review_first","access":{"owner":"act","member":"ask"}}""",
        )
        assertTrue(withAccess.enabled)
        assertEquals("review_first", withAccess.replyMode)
        assertTrue(withAccess.access is JsonObject)
        assertTrue(withAccess.choosesWhoAsks)

        val roundTripped = ModelJson.decodeFromString<BotChannelBinding>(ModelJson.encodeToString(withAccess))
        assertEquals(withAccess, roundTripped)
        assertTrue(roundTripped.choosesWhoAsks)
        assertEquals(withAccess.access, roundTripped.access)

        val withoutAccess = ModelJson.decodeFromString<BotChannelBinding>(
            """{"enabled":true,"replyMode":"review_first"}""",
        )
        assertNull(withoutAccess.access)
        assertFalse(withoutAccess.choosesWhoAsks)
        assertNotEquals(withAccess, withoutAccess)
        assertEquals(withAccess, withoutAccess.copy(access = withAccess.access))

        val numberAccess = ModelJson.decodeFromString<BotChannelBinding>(
            """{"enabled":true,"replyMode":"review_first","access":42}""",
        )
        assertTrue(numberAccess.enabled)
        assertEquals("review_first", numberAccess.replyMode)
        assertFalse(numberAccess.choosesWhoAsks)

        val stringAccess = ModelJson.decodeFromString<BotChannelBinding>(
            """{"enabled":true,"replyMode":"review_first","access":"broken"}""",
        )
        assertTrue(stringAccess.enabled)
        assertFalse(stringAccess.choosesWhoAsks)

        val arrayAccess = ModelJson.decodeFromString<BotChannelBinding>(
            """{"enabled":true,"replyMode":"review_first","access":["owner"]}""",
        )
        assertTrue(arrayAccess.enabled)
        assertFalse(arrayAccess.choosesWhoAsks)
    }
}
