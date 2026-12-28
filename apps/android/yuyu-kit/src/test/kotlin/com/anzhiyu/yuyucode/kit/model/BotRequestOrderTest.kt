package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.push.HostAttention
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class BotRequestOrderTest {
    private val waiting = BotRequest(id = "work", botId = "bot", status = BotRequestStatus.WaitingHost, updatedAt = 10.0)
    private val done = waiting.copy(status = BotRequestStatus.Delivered, updatedAt = 20.0)

    private fun HostCache.receive(request: BotRequest) = apply(HostEventMessage.BotRequestUpdated(request))

    private fun checkAnswer(answer: BotRequest, previous: BotRequest = waiting) {
        val cache = HostCache()
        cache.receive(answer)
        repeat(5) { step ->
            cache.receive(previous.copy(updatedAt = previous.updatedAt + step))
            assertEquals(answer, cache.botRequests[answer.id])
        }
    }

    @Test fun cancelSurvivesFiveOldPushes() =
        checkAnswer(waiting.copy(status = BotRequestStatus.Cancelled, updatedAt = 20.0))

    @Test fun archiveSurvivesFiveOldPushes() =
        checkAnswer(done.copy(archivedAt = 30.0, updatedAt = 30.0), done)

    @Test fun retrySurvivesFiveOldPushes() =
        checkAnswer(waiting.copy(status = BotRequestStatus.Queued, updatedAt = 20.0))

    @Test fun equalAndNewerUpdatesApplyAndAFullListCanResetTheClock() {
        val cache = HostCache()
        cache.receive(waiting)
        val running = waiting.copy(status = BotRequestStatus.Running)
        cache.receive(running)
        assertEquals(running, cache.botRequests[waiting.id])
        cache.receive(done)
        assertEquals(done, cache.botRequests[waiting.id])
        cache.loadBots(BotList(requests = listOf(waiting)))
        assertEquals(waiting, cache.botRequests[waiting.id])
        cache.receive(running.copy(updatedAt = 11.0))
        assertEquals(BotRequestStatus.Running, cache.botRequests[waiting.id]?.status)
    }

    @Test fun stalePushCannotTriggerAnotherDelivery() {
        val cache = HostCache()
        cache.receive(waiting)
        val statuses = listOf(done, waiting, done).map { request ->
            val event = YuyuJson.parseToJsonElement(
                """{"type":"bot.request","request":{"id":"work","botId":"bot",
                    "status":"${request.status.rawValue}","updatedAt":${request.updatedAt}}}""",
            )
            // Notifications arrive separately as attention events.
            assertNull(HostAttention.fromEvent(event))
            cache.apply(HostEventMessage.fromJson(event))
            cache.botRequests.getValue(request.id).status
        }
        assertEquals(List(3) { BotRequestStatus.Delivered }, statuses)
    }
}
