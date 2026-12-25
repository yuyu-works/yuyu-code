package com.anzhiyu.yuyucode.android.ui.composer

import com.anzhiyu.yuyucode.kit.model.AgentEntry
import com.anzhiyu.yuyucode.kit.model.FromChannel
import com.anzhiyu.yuyucode.kit.model.FromDevice
import com.anzhiyu.yuyucode.kit.model.FromSession
import com.anzhiyu.yuyucode.kit.model.FromYuyuEvent
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.UserEntry
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class ComposerInputHistoryTest {

    private fun userEntry(
        id: String,
        text: String,
        from: FromSession? = null,
        device: FromDevice? = null,
        approval: Boolean? = null,
        kettu: Boolean? = null,
        channel: FromChannel? = null,
        kettuEvent: FromYuyuEvent? = null,
    ): ThreadEntry.User = ThreadEntry.User(
        UserEntry(
            id = id,
            content = listOf(UserContent.Text(text)),
            from = from,
            device = device,
            approval = approval,
            kettu = kettu,
            channel = channel,
            kettuEvent = kettuEvent,
        ),
    )

    @Test
    fun excludesInterSessionAppAppEventApprovalAndBlankEntries() {
        val fromOtherSession = userEntry(
            id = "u-from",
            text = "Message from another session",
            from = FromSession(sessionId = "sess-other", title = "Helper"),
        )
        val fromApp = userEntry(
            id = "u-kettu",
            text = "App generated prompt",
            kettu = true,
        )
        val fromAppEvent = userEntry(
            id = "u-event",
            text = "Resumed after restart",
            kettuEvent = FromYuyuEvent.Resumed(reason = "restart"),
        )
        val fromApproval = userEntry(
            id = "u-approval",
            text = "Allowed tool call",
            approval = true,
        )
        val blank = userEntry(id = "u-blank", text = "  \n\t ")

        // UserEntry.fromJson puts non-session `from` payloads with an event into `kettuEvent`.
        val decodedEventOnly = UserEntry.fromJson(
            Json.parseToJsonElement(
                """
                {
                  "id": "u-json-event",
                  "content": [{"type": "text", "text": "Retried turn"}],
                  "from": {"event": {"kind": "retried"}}
                }
                """.trimIndent(),
            ).jsonObject,
        )
        val decodedKettuFrom = UserEntry.fromJson(
            Json.parseToJsonElement(
                """
                {
                  "id": "u-json-kettu",
                  "content": [{"type": "text", "text": "Kettu divider"}],
                  "from": {"kind": "kettu", "event": {"kind": "retried"}}
                }
                """.trimIndent(),
            ).jsonObject,
        )

        assertNull(decodedEventOnly.from)
        assertNull(decodedEventOnly.kettu)
        assertEquals(FromYuyuEvent.Retried, decodedEventOnly.kettuEvent)

        assertNull(recallableHistoryText(fromOtherSession.entry))
        assertNull(recallableHistoryText(fromApp.entry))
        assertNull(recallableHistoryText(fromAppEvent.entry))
        assertNull(recallableHistoryText(fromApproval.entry))
        assertNull(recallableHistoryText(blank.entry))
        assertNull(recallableHistoryText(decodedEventOnly))
        assertNull(recallableHistoryText(decodedKettuFrom))

        val combined = combineComposerHistory(
            sentHistory = emptyList(),
            entries = listOf(
                fromOtherSession,
                fromApp,
                fromAppEvent,
                fromApproval,
                blank,
                ThreadEntry.User(decodedEventOnly),
                ThreadEntry.User(decodedKettuFrom),
            ),
        )
        assertEquals(emptyList<String>(), combined)
    }

    @Test
    fun keepsOwnDeviceAndChannelMessagesWithOrderDeduplicationAndCap() {
        val entries = listOf(
            userEntry(id = "u-1", text = "  first own prompt  "),
            ThreadEntry.Agent(AgentEntry(id = "a-1", markdown = "reply")),
            userEntry(
                id = "u-2",
                text = "from another session",
                from = FromSession(sessionId = "sess-2"),
            ),
            userEntry(
                id = "u-3",
                text = "from desktop",
                device = FromDevice(id = "dev-1", name = "MacBook"),
            ),
            userEntry(
                id = "u-4",
                text = "from chat channel",
                channel = FromChannel(channelKey = "tg:1", title = "Telegram"),
            ),
            userEntry(
                id = "u-5",
                text = "approval receipt",
                approval = true,
            ),
            userEntry(id = "u-6", text = "first own prompt"),
            userEntry(id = "u-7", text = "newest own prompt"),
        )

        val combined = combineComposerHistory(
            sentHistory = listOf("local draft sent", "from desktop"),
            entries = entries,
        )

        assertEquals(
            listOf(
                "local draft sent",
                "from desktop",
                "newest own prompt",
                "first own prompt",
                "from chat channel",
            ),
            combined,
        )
    }

    @Test
    fun capsCombinedHistoryAtFortyEntries() {
        val entries = (1..50).map { i -> userEntry(id = "u-$i", text = "prompt $i") }
        val combined = combineComposerHistory(
            sentHistory = listOf("local 1", "local 2"),
            entries = entries,
        )
        assertEquals(COMPOSER_HISTORY_LIMIT, combined.size)
        assertEquals("local 1", combined[0])
        assertEquals("local 2", combined[1])
        assertEquals("prompt 50", combined[2])
        assertEquals("prompt 13", combined[39])
    }
}
