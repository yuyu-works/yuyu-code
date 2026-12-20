package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

/**
 * A message shown before the host has it: where its bubble settles, and how one whose answer was
 * lost is told from one that never arrived.
 */
class OptimisticSendTest {

    private val goOn = listOf(UserContent.Text("Go on"))

    private fun obj(raw: String): JsonObject = YuyuJson.parseToJsonElement(raw).jsonObject

    private fun device(id: String?) = if (id == null) "" else """, "device": { "id": "$id", "name": "Phone" }"""

    private fun message(id: String, text: String, at: Long, device: String? = PHONE): JsonObject = obj(
        """{ "kind": "user", "id": "$id", "content": [{ "type": "text", "text": "$text" }], "at": $at${device(device)} }""",
    )

    private val takeover = obj("""{ "kind": "takeover", "id": "k:1", "agentId": "codex", "turns": 1, "omitted": 0, "carried": "" }""")

    private fun thread(vararg entries: JsonObject, queue: String = "", older: Int? = null): ThreadState =
        ThreadState.fromSnapshot(
            SessionSnapshot(
                session = obj(
                    """
                    {
                      "id": "s1", "agentId": "claude-code", "projectPath": "/tmp/project", "status": "ready",
                      "config": [], "commands": [], "createdAt": 1, "updatedAt": 1, "origin": "user",
                      "queue": [$queue], "queuePaused": false
                    }
                    """.trimIndent(),
                ),
                entries = entries.toList(),
                seq = 0,
                older = older,
            ),
        )

    private fun find(mark: SentMark, thread: ThreadState, taken: MutableSet<String> = HashSet()) =
        mark.delivery(goOn, thread, ownDeviceId = PHONE, taken = taken)

    @Test
    fun `a bubble settles under the takeover line of its batch`() {
        val thread = thread(message("e:1", "Hi", at = 1))
        val sends = OptimisticSendTracker()
        val bubble = sends.beginSend(goOn, thread, sentAtMs = 10_000)
        assertEquals(listOf("e:1", bubble.id), thread.entries.map { it.id })

        val batches = listOf(
            PatchBatch(
                sessionId = "s1",
                seq = 1,
                patches = listOf(Patch.EntryAdd(takeover), Patch.SessionUpdate(obj("""{ "agentId": "codex" }"""))),
            ),
            PatchBatch(sessionId = "s1", seq = 2, patches = listOf(Patch.EntryAdd(message("e:2", "Go on", at = 10_000)))),
        )
        thread.apply(batches)
        assertEquals(listOf(bubble.id), sends.onPatchesApplied(thread, batches, PHONE))
        assertEquals(listOf("e:1", "k:1", "e:2"), thread.entries.map { it.id })
        assertTrue(!sends.hasPending)
    }

    @Test
    fun `a snapshot settles the bubbles whose messages it has`() {
        val thread = thread(message("e:1", "Go on", at = 1_000))
        val sends = OptimisticSendTracker()
        val first = sends.beginSend(goOn, thread, sentAtMs = 100_000)
        val second = sends.beginSend(goOn, thread, sentAtMs = 100_100)

        val fresh = thread(message("e:1", "Go on", at = 1_000), message("e:2", "Go on", at = 100_500))
        assertEquals(listOf(first.id), sends.onSnapshotLoaded(fresh, PHONE))
        assertEquals(listOf("e:1", "e:2", second.id), fresh.entries.map { it.id })
    }

    @Test
    fun `a lost answer is settled by the message in the thread`() {
        val before = thread(message("e:1", "Go on", at = 1_000))
        val mark = SentMark.of(before, at = 100_000)
        assertEquals("e:1", mark.after)

        // The same words sent earlier, or from elsewhere, are another message.
        assertEquals(SentMark.Delivery.MISSING, find(mark, before))
        val elsewhere = thread(message("e:1", "Go on", at = 1_000), message("e:2", "Go on", at = 100_500, device = null))
        assertEquals(SentMark.Delivery.MISSING, find(mark, elsewhere))
        val after = thread(message("e:1", "Go on", at = 1_000), takeover, message("e:2", "Go on", at = 100_500))
        assertEquals(SentMark.Delivery.ARRIVED, find(mark, after))
    }

    @Test
    fun `a lost answer is settled by the message in the queue`() {
        val queued = """{ "id": "q:1", "content": [{ "type": "text", "text": "Go on" }], "at": 100500${device(PHONE)} }"""
        val after = thread(message("e:1", "Hi", at = 1_000), queue = queued)
        assertEquals(SentMark.Delivery.ARRIVED, find(SentMark(after = "e:1", at = 100_000), after))
    }

    @Test
    fun `two messages with the same words need a copy each`() {
        val mark = SentMark(after = "e:1", at = 100_000)
        val after = thread(message("e:1", "Hi", at = 1_000), message("e:2", "Go on", at = 100_500))
        val taken = HashSet<String>()
        assertEquals(SentMark.Delivery.ARRIVED, find(mark, after, taken))
        assertEquals(SentMark.Delivery.MISSING, find(mark, after, taken))
    }

    @Test
    fun `a page that starts after a message went cannot tell whether it arrived`() {
        val mark = SentMark(after = "e:1", at = 100_000)
        val later = message("e:90", "Something else", at = 9_000_000)
        assertEquals(SentMark.Delivery.UNKNOWN, find(mark, thread(later, older = 40)))
        assertEquals(SentMark.Delivery.MISSING, find(mark, thread(later)))
        // One that reaches back past the time it went shows all there was.
        val covering = thread(message("e:40", "Earlier", at = 5_000), later, older = 20)
        assertEquals(SentMark.Delivery.MISSING, find(mark, covering))
    }

    @Test
    fun `an unsent message keeps where the thread was when it went`(@TempDir dir: File) {
        val sent = UnsentMessage(id = "u-1", text = "Go on", content = goOn, createdAt = 5, sent = SentMark(after = "e:1", at = 5))
        val store = DraftStore(folder = dir, delayMillis = 0L)
        store.save(hostId = "h1", sessionId = "s1", draft = SessionDraft(unsent = listOf(sent)))
        store.flushNow()
        assertEquals(listOf(sent), DraftStore(folder = dir, delayMillis = 0L).read("h1", "s1")?.unsent)

        // As saved before marks were.
        val saved = """{ "id": "u-2", "text": "Hi", "content": [{ "type": "text", "text": "Hi" }], "createdAt": 5 }"""
        assertNull(ModelJson.decodeFromString<UnsentMessage>(saved).sent)
    }

    private companion object {
        const val PHONE = "phone-1"
    }
}
