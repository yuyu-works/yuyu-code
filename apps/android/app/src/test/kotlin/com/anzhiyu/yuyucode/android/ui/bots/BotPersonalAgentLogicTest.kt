package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.artifacts.ArtifactExportFormat
import com.anzhiyu.yuyucode.android.ui.artifacts.forwardFormatsForKind
import com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItem
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.BotDeliverable
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.BotHandoffEntry
import com.anzhiyu.yuyucode.kit.model.BotReassignRef
import com.anzhiyu.yuyucode.kit.model.BotReceiptEntry
import com.anzhiyu.yuyucode.kit.model.BotReceiptJob
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotPersonalAgentLogicTest {

    private fun bot(
        id: String,
        name: String,
        paused: Boolean = false,
    ): BotView = BotView(
        id = id,
        name = name,
        handle = id,
        paused = paused,
    )

    @Test
    fun resolveReassignCandidates_excludesPersonalBotAndOrdersCurrentThenActiveThenPaused() {
        val assistant = bot("b-assistant", "Assistant")
        val finance = bot("b-finance", "Finance")
        val ops = bot("b-ops", "Ops", paused = true)
        val dev = bot("b-dev", "Dev")

        val result = resolveReassignCandidates(
            bots = listOf(assistant, ops, dev, finance),
            personalBotId = assistant.id,
            currentTargetBotId = finance.id,
        )

        assertEquals(listOf("b-finance", "b-dev", "b-ops"), result.map { it.bot.id })
        assertTrue(result[0].isCurrent)
        assertFalse(result[1].isCurrent)
        assertFalse(result[2].isCurrent)
    }

    @Test
    fun canReassignJob_honorsCapabilityFlagStatusAndReassignedState() {
        assertFalse(canReassignJob(BotRequestStatus.Running, null, supportsPersonalAgent = false))
        assertTrue(canReassignJob(BotRequestStatus.Running, null, supportsPersonalAgent = true))
        assertTrue(canReassignJob(BotRequestStatus.Queued, null, supportsPersonalAgent = true))
        assertTrue(canReassignJob(BotRequestStatus.WaitingHost, null, supportsPersonalAgent = true))
        assertTrue(canReassignJob(BotRequestStatus.Failed, null, supportsPersonalAgent = true))

        assertFalse(canReassignJob(BotRequestStatus.Delivered, null, supportsPersonalAgent = true))
        assertFalse(canReassignJob(BotRequestStatus.Cancelled, null, supportsPersonalAgent = true))
        assertFalse(canReassignJob(BotRequestStatus.Expired, null, supportsPersonalAgent = true))
        assertFalse(
            canReassignJob(
                BotRequestStatus.Running,
                BotReassignRef(kind = "bot", botId = "b2", botName = "Dev"),
                supportsPersonalAgent = true,
            ),
        )
    }

    @Test
    fun capabilityGate_hidesPersonalCardsWhenFeatureMissing() {
        val delivery = BotDeliveryEntry(
            id = "e-del-1",
            botId = "b-assistant",
            requestId = "req-1",
            title = "Quote sheet",
            fromBotId = "b-finance",
            deliverables = listOf(
                BotDeliverable.Artifact(
                    artifactId = "art-1",
                    version = 1,
                    title = "Q2 Quote",
                    artifactType = "sheet",
                ),
            ),
        )
        assertFalse(shouldRenderPersonalDeliverablesCard(delivery, null, supportsPersonalAgent = false))
        assertTrue(shouldRenderPersonalDeliverablesCard(delivery, null, supportsPersonalAgent = true))

        val legacyCodeDelivery = BotDeliveryEntry(
            id = "e-del-2",
            botId = "b-dev",
            requestId = "req-2",
            title = "PR fix",
            delivery = BotDelivery(summary = "Ready"),
        )
        assertFalse(shouldRenderPersonalDeliverablesCard(legacyCodeDelivery, null, supportsPersonalAgent = true))

        val receipt = BotReceiptEntry(
            id = "e-rec-1",
            botId = "b-assistant",
            jobs = listOf(
                BotReceiptJob(
                    requestId = "req-1",
                    title = "Quote sheet",
                    targetBotId = "b-finance",
                    routingReason = "Finance handles quotes",
                ),
            ),
        )
        val unsupportedHost = HostUiState(id = "h1", name = "Mac", supportsPersonalAgent = false)
        val supportedHost = HostUiState(id = "h1", name = "Mac", supportsPersonalAgent = true)
        assertFalse(shouldRenderPersonalReceiptCard(receipt, unsupportedHost, isPersonalAgentChat = true))
        assertTrue(shouldRenderPersonalReceiptCard(receipt, supportedHost, isPersonalAgentChat = false))
    }

    @Test
    fun findDeliveryTimelineTarget_prefersDeliveryOverHandoffAndReceipt() {
        val receiptItem = SessionTimelineItem.Entry(
            ThreadEntry.BotReceipt(
                BotReceiptEntry(
                    id = "e-receipt",
                    botId = "b-assistant",
                    jobs = listOf(BotReceiptJob(requestId = "req-42", title = "Make quote")),
                ),
            ),
        )
        val handoffItem = SessionTimelineItem.Entry(
            ThreadEntry.BotHandoff(
                BotHandoffEntry(
                    id = "e-handoff",
                    botId = "b-finance",
                    handoffId = "req-42",
                ),
            ),
        )
        val deliveryItem = SessionTimelineItem.Entry(
            ThreadEntry.BotDelivery(
                BotDeliveryEntry(
                    id = "e-delivery",
                    botId = "b-assistant",
                    requestId = "req-42",
                    title = "Quote ready",
                ),
            ),
        )

        val preferred = findDeliveryTimelineTarget(
            items = listOf(receiptItem, handoffItem, deliveryItem),
            requestId = "req-42",
            headerCount = 1,
        )
        assertEquals(DeliveryTimelineTarget(lazyListIndex = 3, entryId = "e-delivery"), preferred)

        val fallbackReceipt = findDeliveryTimelineTarget(
            items = listOf(receiptItem),
            requestId = "req-42",
            headerCount = 0,
        )
        assertEquals(DeliveryTimelineTarget(lazyListIndex = 0, entryId = "e-receipt"), fallbackReceipt)

        assertNull(findDeliveryTimelineTarget(listOf(receiptItem), "req-missing", headerCount = 0))
    }

    @Test
    fun formatHelpers_andDeliverableFormats_returnHumanReadableValues() {
        assertEquals("<1 min", formatWorkedDurationText(25_000.0, chinese = false))
        assertEquals("<1 分钟", formatWorkedDurationText(25_000.0, chinese = true))
        assertEquals("12 min", formatWorkedDurationText(12 * 60_000.0, chinese = false))
        assertEquals("12 分钟", formatWorkedDurationText(12 * 60_000.0, chinese = true))
        assertEquals("1h 15m", formatWorkedDurationText(75 * 60_000.0, chinese = false))
        assertEquals("1 小时 15 分钟", formatWorkedDurationText(75 * 60_000.0, chinese = true))
        assertNull(formatWorkedDurationText(null, chinese = false))
        assertNull(formatWorkedDurationText(0.0, chinese = false))

        assertEquals("34 KB", formatDeliverableFileSize(34 * 1024L))
        assertEquals("1.5 MB", formatDeliverableFileSize((1.5 * 1024 * 1024).toLong()))
        assertNull(formatDeliverableFileSize(0L))

        assertEquals(ArtifactKind.SHEET, deliverableArtifactKind("sheet"))
        assertEquals(ArtifactKind.DOCUMENT, deliverableArtifactKind("document"))
        assertEquals(ArtifactKind.SLIDES, deliverableArtifactKind("slides"))
        assertEquals(ArtifactKind.CANVAS, deliverableArtifactKind("canvas"))
        assertEquals(ArtifactKind.WEB, deliverableArtifactKind("page"))

        assertEquals(ArtifactExportFormat.EXCEL, deliverablePrimaryExportFormat("sheet"))
        assertEquals(ArtifactExportFormat.WORD, deliverablePrimaryExportFormat("document"))
        assertEquals(ArtifactExportFormat.POWERPOINT, deliverablePrimaryExportFormat("slides"))
        assertEquals(ArtifactExportFormat.PDF, deliverablePrimaryExportFormat("page"))

        assertTrue(ArtifactExportFormat.PDF in forwardFormatsForKind(ArtifactKind.DOCUMENT))
        assertTrue(ArtifactExportFormat.PDF in forwardFormatsForKind(ArtifactKind.SLIDES))
        assertTrue(ArtifactExportFormat.EXCEL in forwardFormatsForKind(ArtifactKind.SHEET))
        assertEquals(listOf(ArtifactExportFormat.PDF), forwardFormatsForKind(ArtifactKind.WEB))
    }
}
