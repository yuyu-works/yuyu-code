package com.anzhiyu.yuyucode.android.system

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.BotDeliveryDeepLinkTarget
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.resolveBotDeliveryDeepLinkTarget
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotDeliverable
import com.anzhiyu.yuyucode.kit.model.BotHandoffStatus
import com.anzhiyu.yuyucode.kit.model.BotHandoffView
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSource
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.PushPrimaryDeliverable

class DeliveryNotificationDeepLinkTest {

    @Test
    fun `synthesizes human-readable delivery notification copy and preserves host copy when provided`() {
        val primary = PushPrimaryDeliverable(
            kind = "artifact",
            title = "January Quote.xlsx",
            artifactId = "art-1",
        )
        val (explicitTitle, explicitBody) = YuyuNotificationManager.formatBotDeliveryNotificationCopy(
            botName = "Quotes",
            hostName = "Studio",
            title = "Quotes delivered",
            body = "200 units total ¥356,000. Tap to send back.",
            deliverableCount = 2,
            primaryDeliverable = primary,
        )
        assertEquals("Quotes delivered", explicitTitle)
        assertEquals("200 units total ¥356,000. Tap to send back.", explicitBody)

        val (synthTitle, synthBody) = YuyuNotificationManager.formatBotDeliveryNotificationCopy(
            botName = "Quotes",
            hostName = "Studio",
            title = "",
            body = "",
            deliverableCount = 2,
            primaryDeliverable = primary,
        )
        assertTrue(synthTitle.contains("Quotes"))
        assertTrue(synthBody.contains("January Quote.xlsx"))
        assertTrue(synthBody.contains("1"))
    }

    @Test
    fun `deep links notification taps to BotChat delivery card and quick action to Artifact`() {
        val assistant = BotView(
            id = "bot-assist1",
            name = "My Assistant",
            mainSessionId = "sess-main-1",
            chats = listOf(
                BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "sess-main-1"),
                BotChat(id = "chat-2", kind = BotChatKind.USER, sessionId = "sess-user-2"),
            ),
        )
        val homeState = HostUiState(
            id = "host-home",
            name = "MacBook",
            bots = listOf(assistant),
            supportsPersonalAgent = true,
            personalBotId = "bot-assist1",
        )
        val states = mapOf("host-home" to homeState)

        // Tap notification -> opens BotChat scrolled to delivery requestId on matching chat.
        val chatTarget = resolveBotDeliveryDeepLinkTarget(
            hostId = "host-home",
            botId = "bot-assist1",
            sessionId = "sess-user-2",
            requestId = "req-quote-1",
            artifactId = "art-1",
            deliverableHostId = "host-office",
            openArtifactDirectly = false,
            hostStatesById = states,
            onlineHostIds = setOf("host-home"),
        )
        assertEquals(
            BotDeliveryDeepLinkTarget.OpenBotChat(
                hostId = "host-home",
                botId = "bot-assist1",
                chatId = "chat-2",
                focusRequestId = "req-quote-1",
            ),
            chatTarget,
        )

        // Quick action when remote computer is online & paired -> opens directly on remote host.
        val directArtifact = resolveBotDeliveryDeepLinkTarget(
            hostId = "host-home",
            botId = "bot-assist1",
            sessionId = "sess-main-1",
            requestId = "req-quote-1",
            artifactId = "art-1",
            deliverableHostId = "host-office",
            openArtifactDirectly = true,
            hostStatesById = states,
            onlineHostIds = setOf("host-home", "host-office"),
        )
        assertEquals(
            BotDeliveryDeepLinkTarget.OpenArtifact(
                viewerHostId = "host-office",
                artifactId = "art-1",
                proxySourceHostId = null,
                sourceBotId = "bot-assist1",
            ),
            directArtifact,
        )

        // Quick action when remote computer is not paired/online -> proxies through Home Host.
        val proxiedArtifact = resolveBotDeliveryDeepLinkTarget(
            hostId = "host-home",
            botId = "bot-assist1",
            sessionId = "sess-main-1",
            requestId = "req-quote-1",
            artifactId = "art-1",
            deliverableHostId = "host-office",
            openArtifactDirectly = true,
            hostStatesById = states,
            onlineHostIds = setOf("host-home"),
        )
        assertEquals(
            BotDeliveryDeepLinkTarget.OpenArtifact(
                viewerHostId = "host-home",
                artifactId = "art-1",
                proxySourceHostId = "host-office",
                sourceBotId = "bot-assist1",
            ),
            proxiedArtifact,
        )

        // Legacy notification without botId or matching Bot -> falls back safely to session.
        val legacy = resolveBotDeliveryDeepLinkTarget(
            hostId = "host-home",
            botId = null,
            sessionId = "sess-normal-9",
            requestId = null,
            artifactId = null,
            deliverableHostId = null,
            openArtifactDirectly = false,
            hostStatesById = states,
            onlineHostIds = setOf("host-home"),
        )
        assertEquals(
            BotDeliveryDeepLinkTarget.OpenSessionFallback("host-home", "sess-normal-9"),
            legacy,
        )
        assertNull((chatTarget as? BotDeliveryDeepLinkTarget.OpenArtifact)?.artifactId)
    }

    @Test
    fun `infers remote deliverable hostId from botRequests or handoffs when push payload omits it`() {
        val assistant = BotView(
            id = "bot-assist1",
            name = "My Assistant",
            mainSessionId = "sess-main-1",
            handoffs = listOf(
                BotHandoffView(
                    id = "ho-2",
                    toBotId = "bot-quote",
                    targetHostId = "host-office",
                    title = "Q2 quote",
                    status = BotHandoffStatus.COMPLETED,
                    deliverables = listOf(
                        BotDeliverable.Artifact(
                            artifactId = "art-from-handoff",
                            title = "Quote.xlsx",
                            hostId = "host-office",
                        ),
                    ),
                ),
            ),
        )
        val linkedReq = BotRequest(
            id = "req-1",
            botId = "bot-quote",
            title = "Q2 quote",
            targetHostId = "host-remote",
            status = BotRequestStatus.Delivered,
            source = BotRequestSource(kind = BotRequestSourceKind.Handoff, handoffId = "ho-1"),
            deliverables = listOf(
                BotDeliverable.Artifact(
                    artifactId = "art-from-req",
                    title = "Summary.md",
                    hostId = "host-remote",
                ),
            ),
        )
        val homeState = HostUiState(
            id = "host-home",
            name = "MacBook",
            bots = listOf(assistant),
            botRequests = listOf(linkedReq),
            supportsPersonalAgent = true,
            personalBotId = "bot-assist1",
        )
        val states = mapOf("host-home" to homeState)

        // Push omits deliverableHostId -> resolves via botRequests (proxies via home host when remote offline).
        val fromRequest = resolveBotDeliveryDeepLinkTarget(
            hostId = "host-home",
            botId = "bot-assist1",
            sessionId = "sess-main-1",
            requestId = "req-1",
            artifactId = "art-from-req",
            deliverableHostId = null,
            openArtifactDirectly = true,
            hostStatesById = states,
            onlineHostIds = setOf("host-home"),
        )
        assertEquals(
            BotDeliveryDeepLinkTarget.OpenArtifact(
                viewerHostId = "host-home",
                artifactId = "art-from-req",
                proxySourceHostId = "host-remote",
                sourceBotId = "bot-assist1",
            ),
            fromRequest,
        )

        // Push omits deliverableHostId -> resolves via bot.handoffs (opens directly when office host online).
        val fromHandoff = resolveBotDeliveryDeepLinkTarget(
            hostId = "host-home",
            botId = "bot-assist1",
            sessionId = "sess-main-1",
            requestId = "ho-2",
            artifactId = "art-from-handoff",
            deliverableHostId = null,
            openArtifactDirectly = true,
            hostStatesById = states,
            onlineHostIds = setOf("host-home", "host-office"),
        )
        assertEquals(
            BotDeliveryDeepLinkTarget.OpenArtifact(
                viewerHostId = "host-office",
                artifactId = "art-from-handoff",
                proxySourceHostId = null,
                sourceBotId = "bot-assist1",
            ),
            fromHandoff,
        )
    }
}
