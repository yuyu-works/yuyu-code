package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.*
import kotlinx.serialization.json.*
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.util.Base64

class RemoteDesktopMediaVectorsTest {
    private val vectors = Json.parseToJsonElement(
        checkNotNull(javaClass.getResourceAsStream("/rd-media-vectors.json")).bufferedReader().use { it.readText() }
    ).jsonObject

    private fun JsonElement.rows(key: String) = jsonObject.getValue(key).jsonArray.map { it.jsonObject }
    private fun String.bytes() = Base64.getDecoder().decode(this)
    private fun ByteArray.b64() = Base64.getEncoder().encodeToString(this)
    private fun JsonObject.bytes(key: String = "bytes") = str(key)!!.bytes()
    private fun JsonObject.at() = getValue("at").jsonPrimitive.long
    private fun RemoteDesktopVideoPacket.wire() = RemoteDesktopBinaryCodec.encodeVideoPacket(this)
    private fun packet(row: JsonObject) = RemoteDesktopVideoPacket(
        RemoteDesktopFrameKind.fromRaw(row.str("kind"))!!, row.int("displayIndex")!!,
        row.bool("cursorIncluded")!!, row.bool("hardwareEncoded")!!, row.long("seq")!!.toUInt(),
        row.long("timestampUs")!!.toULong(), row.int("width")!!, row.int("height")!!, row.bytes("payload")
    )

    @Test fun packetsAndParity() {
        for (row in vectors.rows("shards")) {
            val s = MediaShard.parse(row.bytes())
            val rtp = ByteArray(12) + row.bytes()
            val fromTrack = MediaShard.parse(rtp, 12)
            assertEquals(s?.sequence, fromTrack?.sequence)
            if (s != null) assertArrayEquals(s.payload, fromTrack!!.payload)
            val expected = row["shard"] as? JsonObject
            assertEquals(expected == null, s == null)
            if (s != null && expected != null) {
                assertEquals(expected.long("sequence"), s.sequence.toUInt().toLong())
                assertEquals(expected.long("frame"), s.frame.toUInt().toLong())
                assertEquals(expected.bool("key"), s.key)
                assertEquals(expected.bool("resent"), s.resent)
                assertEquals(expected.double("captured"), s.captured)
                assertEquals(expected.double("sent"), s.sent)
                assertEquals(expected.int("rtt"), s.rtt)
                assertEquals(expected.int("segment"), s.segment)
                assertEquals(expected.int("bytes"), s.bytes)
                assertEquals(expected.int("blocks"), s.blocks)
                assertEquals(expected.int("block"), s.block)
                assertEquals(expected.int("data"), s.data)
                assertEquals(expected.int("parity"), s.parity)
                assertEquals(expected.int("index"), s.index)
                assertArrayEquals(expected.bytes("payload"), s.payload)
            }
        }
        for (row in vectors.rows("pings"))
            assertEquals(row.long("frame"), mediaPing(row.bytes())?.toUInt()?.toLong())
        for (row in vectors.rows("sides"))
            assertEquals(row.str("bytes"), mediaSide(row.bytes("payload"))?.b64())
        for (row in vectors.rows("parity")) {
            val data = row.getValue("data").jsonArray.map { it.jsonPrimitive.content.bytes() }
            val parity = row.getValue("parity").jsonArray.map { it.jsonPrimitive.content.bytes() }
            val shards = (data + parity).withIndex().associateTo(linkedMapOf()) { it.index to it.value }
            row.getValue("missing").jsonArray.forEach { shards.remove(it.jsonPrimitive.int) }
            val repaired = MediaParity.repair(shards, data.size)
            assertEquals(row.bool("repaired"), repaired)
            if (repaired) data.forEachIndexed { i, bytes -> assertArrayEquals(bytes, shards[i]) }
        }
        for (row in vectors.rows("feedback")) {
            val f = row["feedback"] as? JsonObject ?: continue // Only the host decodes reports.
            fun triples(key: String) = f.getValue(key).jsonArray.map {
                val (id, block, index) = it.jsonArray
                MediaRequest(id.jsonPrimitive.long.toInt(), block.jsonPrimitive.int, index.jsonPrimitive.int)
            }
            val samples = f.rows("samples").map {
                MediaSample(it.int("segment")!!, it.int("count")!!, it.int("bytes")!!,
                    it.double("first")!!, it.double("last")!!, it.double("firstSent")!!,
                    it.double("lastSent")!!, it.double("delay")!!, it.double("idle")!!)
            }
            assertArrayEquals(row.bytes(), mediaFeedback(f.long("sequence")!!.toInt(), f.long("key")?.toInt(),
                f.double("echo"), f.double("held")!!, f.double("delay"), samples, triples("requests"), triples("losses")))
        }
    }

    @Test fun picturesAndConfig() {
        for (row in vectors.rows("pictures")) {
            val picture = MediaPicture.decode(row.bytes())
            assertEquals((row["frame"] as? JsonObject)?.let(::packet), picture?.frame)
            assertEquals((row["config"] as? JsonObject)?.let(::packet), picture?.config)
        }
        for (row in vectors.rows("matchesConfig")) {
            assertEquals(row.bool("matches"), mediaMatches(packet(row.getValue("config").jsonObject), packet(row.getValue("frame").jsonObject)))
        }
    }

    @Test fun signals() {
        for (row in vectors.rows("sdp"))
            assertEquals(row.bool("valid"), mediaSdp(row.str("sdp")!!) != null)
        for (row in vectors.rows("candidates"))
            assertEquals(row.bool("valid"), mediaCandidate(row.str("candidate")!!, row.str("mid")))
    }

    @Test fun receiverTraces() {
        for (trace in vectors.rows("traces")) {
            val sent = mutableListOf<String>()
            val shown = mutableListOf<Pair<String, Double>>()
            val rx = MediaReceiver({ sent.add(it.b64()) }) { p, time -> shown.add(p.wire().b64() to time) }
            for (step in trace.rows("steps")) {
                val now = step.at().toDouble()
                val bytes = step.str("packet")
                if (bytes != null) rx.receive(bytes.bytes(), now) else rx.tick(now, step.bool("hidden")!!)
                val id = trace.str("name") + " at " + now
                assertEquals(step.getValue("send").jsonArray.map { it.jsonPrimitive.content }, sent, id)
                assertEquals(step.rows("show").map { it.str("bytes")!! to it.double("captured")!! }, shown, id)
                assertEquals(step.double("waitingSince"), rx.waitingSince, id)
                assertEquals(step.double("lastReceived"), rx.lastReceived, id)
                sent.clear()
                shown.clear()
            }
        }
    }

    private fun MediaPicture.wire() = config?.let { it.wire() + frame.wire() } ?: frame.wire()

    @Test fun viewerTraces() {
        for (trace in vectors.rows("viewers")) {
            var now = 0L
            val sent = mutableListOf<Pair<Long, String>>()
            val shown = mutableListOf<Pair<Long, String>>()
            val back = mutableListOf<Pair<Long, String>>()
            val display = MediaDisplay { shown.add(now to it.wire().b64()) }
            val viewer = MediaViewer(0, { sent.add(now to it.b64()) }, { display.media(it) })
            for (step in trace.rows("steps")) {
                while (viewer.due <= step.at()) {
                    now = viewer.due
                    viewer.tick(now)?.let { back.add(now to it) }
                }
                now = step.at()
                step.bool("hidden")?.let { viewer.hidden(it, now) }
                step.str("video")?.let { display.video(RemoteDesktopBinaryCodec.decodeVideoPacket(it.bytes())) }
                step.str("packet")?.let { viewer.receive(it.bytes(), now) }
            }
            fun expected(key: String) = trace.rows(key).map { it.at() to it.str(if (key=="back") "reason" else "bytes")!! }
            assertEquals(expected("show"), shown, trace.str("name"))
            assertEquals(expected("send"), sent, trace.str("name"))
            assertEquals(expected("back"), back, trace.str("name"))
        }
    }

    @Test fun clickCopiesWaitForClipboardMarkers() {
        val move = RemoteDesktopInputEvent.MouseMove(0.5, 0.25)
        val click = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK)
        for (marker in listOf("clipboard.target", "clipboard.cancel")) {
            val copies = mutableListOf<JsonObject>()
            val writer = MediaInputs { copies.add(Json.parseToJsonElement(it.decodeToString()).jsonArray.single().jsonObject) }
            writer.open(true)
            fun send(message: JsonObject) = writer.prepare(message).also { writer.written(it, 0L) }
            send(RemoteDesktopViewerToHostControl.Input(move).toJson())
            val barrier = send(jsonObj("type" to marker, "id" to 7))
            send(RemoteDesktopViewerToHostControl.Input(click).toJson())
            assertEquals(2L, barrier.long("n"), marker)
            val copy = copies.single()
            assertEquals(click.toJson(), copy["event"], marker)
            assertEquals(barrier.long("n"), copy.long("after"), marker)
        }
    }

    @Test fun inputAndCursorOrdering() {
        val inputs = vectors.getValue("inputs")
        var now = 0L
        val sent = mutableListOf<Pair<Long, String>>()
        val writer = MediaInputs { sent.add(now to it.b64()) }
        for (step in inputs.rows("steps")) {
            while (writer.due <= step.at()) {
                now = writer.due
                writer.repeat(now)
            }
            now = step.at()
            step.bool("open")?.let(writer::open)
            (step["message"] as? JsonObject)?.let {
                val next = writer.prepare(it)
                assertEquals(step["reliable"], next)
                writer.written(next, now)
            }
        }
        assertEquals(inputs.rows("send").map { it.at() to it.str("bytes")!! }, sent)
        val gate = MediaCursor()
        for (step in vectors.rows("cursors")) {
            step.str("image")?.let(gate::image)
            step.str("copy")?.let { assertEquals(step.bool("accept"), gate.copy(it.bytes()) != null) }
            (step["reliable"] as? JsonObject)?.let { assertEquals(step.bool("accept"), gate.reliable(it)) }
        }
    }

    @Test fun reliableCursorWithSameSequenceIsAcceptedAfterFastLaneRejectsUnknownImage() {
        val gate = MediaCursor()
        val id = "0123456789abcdef"
        fun state(n: Int, image: String? = null) = buildJsonObject {
            put("type", "cursor.state")
            put("x", 0.25 * n)
            put("y", 0.5)
            put("visible", true)
            put("shape", "arrow")
            put("n", n)
            if (image != null) put("image", image)
        }
        assertTrue(gate.reliable(state(1)))
        val dropped = state(2, id)
        assertNull(gate.copy(dropped.toString().encodeToByteArray()))
        assertTrue(gate.reliable(dropped))
        gate.image(id)
        assertNull(gate.copy(dropped.toString().encodeToByteArray()))
        assertNotNull(gate.copy(state(3, id).toString().encodeToByteArray()))
    }
}
