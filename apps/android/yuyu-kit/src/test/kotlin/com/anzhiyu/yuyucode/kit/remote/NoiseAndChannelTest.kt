package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicLong

internal fun loadTestResourceText(name: String): String {
    val stream = Thread.currentThread().contextClassLoader.getResourceAsStream(name)
        ?: error("未找到测试资源文件: $name")
    return stream.use { it.readBytes().toString(Charsets.UTF_8) }
}

internal fun loadTestResourceJson(name: String): JsonObject =
    Json.parseToJsonElement(loadTestResourceText(name)).jsonObject

private fun patternBytes(length: Int): ByteArray =
    ByteArray(length) { i -> ((i * 31 + 7) and 0xff).toByte() }

private fun flipByte(data: ByteArray, index: Int): ByteArray =
    data.copyOf().also { it[index] = (it[index].toInt() xor 1).toByte() }

class NoiseAndChannelTest {

    @Test
    fun `Noise 标准向量 IK 与 IKpsk1 双向逐字节复现`() {
        val root = loadTestResourceJson("noise-vectors.json")
        val vectors = root.arr("vectors")!!
        assertEquals(2, vectors.size)
        assertEquals(
            listOf("Noise_IK_25519_AESGCM_SHA256", "Noise_IKpsk1_25519_AESGCM_SHA256"),
            vectors.map { it.str("protocol_name") },
        )

        for (vec in vectors) {
            val protocolName = vec.str("protocol_name")!!
            val pattern = if ("psk1" in protocolName) NoisePattern.IKpsk1 else NoisePattern.IK
            val initStatic = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(vec.str("init_static")!!))
            val initPublic = initStatic.publicKey

            for (asInitiator in listOf(true, false)) {
                val handshake = if (asInitiator) {
                    NoiseHandshake(
                        pattern = pattern,
                        role = NoiseHandshake.Role.Initiator(HexCodec.decode(vec.str("init_remote_static")!!)),
                        staticKey = initStatic,
                        psk = vec.arr("init_psks")?.firstOrNull()?.jsonPrimitive?.content?.let { HexCodec.decode(it) },
                        prologue = HexCodec.decode(vec.str("init_prologue")!!),
                        fixedEphemeral = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(vec.str("init_ephemeral")!!)),
                    )
                } else {
                    NoiseHandshake(
                        pattern = pattern,
                        role = NoiseHandshake.Role.Responder { it.contentEquals(initPublic) },
                        staticKey = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(vec.str("resp_static")!!)),
                        psk = vec.arr("resp_psks")?.firstOrNull()?.jsonPrimitive?.content?.let { HexCodec.decode(it) },
                        prologue = HexCodec.decode(vec.str("resp_prologue")!!),
                        fixedEphemeral = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(vec.str("resp_ephemeral")!!)),
                    )
                }

                var ciphers: NoiseTransportCiphers? = null
                val msgs = vec.arr("messages")!!
                for ((index, msg) in msgs.withIndex()) {
                    val payload = HexCodec.decode(msg.str("payload")!!)
                    val expectedCipher = msg.str("ciphertext")!!
                    val sending = ((index % 2) == 0) == asInitiator
                    if (!handshake.isFinished) {
                        if (sending) {
                            assertEquals(expectedCipher, HexCodec.encode(handshake.writeMessage(payload)))
                        } else {
                            assertArrayEquals(payload, handshake.readMessage(HexCodec.decode(expectedCipher)))
                        }
                        continue
                    }
                    if (ciphers == null) ciphers = handshake.split()
                    if (sending) {
                        assertEquals(expectedCipher, HexCodec.encode(ciphers.send.encrypt(payload)))
                    } else {
                        assertArrayEquals(payload, ciphers.receive.decrypt(HexCodec.decode(expectedCipher)))
                    }
                }
                assertNotNull(ciphers)
                assertEquals(vec.str("handshake_hash"), HexCodec.encode(handshake.handshakeHash()))
            }
        }
    }

    @Test
    fun `Noise 安全性边界：低阶点、拒绝未知公钥、错误 PSK、重放、Rekey 与参数校验`() {
        // 1. 正常双向握手与加密通信
        for (pattern in NoisePattern.entries) {
            val device = NoiseKeyPair.generate()
            val host = NoiseKeyPair.generate()
            val psk = if (pattern == NoisePattern.IKpsk1) ByteArray(32) { 7 } else null
            val init = NoiseHandshake(pattern, NoiseHandshake.Role.Initiator(host.publicKey), device, psk = psk)
            val resp = NoiseHandshake(pattern, NoiseHandshake.Role.Responder { true }, host, psk = psk)
            assertArrayEquals("hello".toByteArray(), resp.readMessage(init.writeMessage("hello".toByteArray())))
            assertArrayEquals(device.publicKey, resp.remoteStaticKey)
            assertArrayEquals("welcome".toByteArray(), init.readMessage(resp.writeMessage("welcome".toByteArray())))
            assertArrayEquals(init.handshakeHash(), resp.handshakeHash())

            val toHost = init.split()
            val toDevice = resp.split()
            assertArrayEquals("up".toByteArray(), toDevice.receive.decrypt(toHost.send.encrypt("up".toByteArray())))
            assertArrayEquals("down".toByteArray(), toHost.receive.decrypt(toDevice.send.encrypt("down".toByteArray())))
            // 禁止重复 split
            val dup = assertThrows(NoiseException::class.java) { init.split() }
            assertEquals(NoiseException.Reason.ALREADY_SPLIT, dup.reason)
        }

        // 2. 低阶点（全 0 临时公钥）拒绝
        run {
            val device = NoiseKeyPair.generate()
            val host = NoiseKeyPair.generate()
            val init = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Initiator(host.publicKey), device)
            val resp = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Responder { true }, host)
            val msg = init.writeMessage()
            ByteArray(32).copyInto(msg, 0)
            val err = assertThrows(NoiseException::class.java) { resp.readMessage(msg) }
            assertEquals(NoiseException.Reason.KEY_EXCHANGE_FAILED, err.reason)
        }

        // 3. 响应方拒绝未知公钥后永久失败
        run {
            val device = NoiseKeyPair.generate()
            val host = NoiseKeyPair.generate()
            val init = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Initiator(host.publicKey), device)
            val resp = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Responder { false }, host)
            val m1 = init.writeMessage("hi".toByteArray())
            assertEquals(NoiseException.Reason.REFUSED, assertThrows(NoiseException::class.java) { resp.readMessage(m1) }.reason)
            assertNull(resp.remoteStaticKey)
            assertEquals(NoiseException.Reason.FAILED, assertThrows(NoiseException::class.java) { resp.writeMessage() }.reason)
        }

        // 4. 错误 PSK / 篡改密文 / 错误 prologue
        run {
            val device = NoiseKeyPair.generate()
            val host = NoiseKeyPair.generate()
            val init = NoiseHandshake(NoisePattern.IKpsk1, NoiseHandshake.Role.Initiator(host.publicKey), device, psk = ByteArray(32) { 7 })
            val resp = NoiseHandshake(NoisePattern.IKpsk1, NoiseHandshake.Role.Responder { true }, host, psk = ByteArray(32) { 8 })
            assertEquals(NoiseException.Reason.DECRYPT_FAILED, assertThrows(NoiseException::class.java) { resp.readMessage(init.writeMessage()) }.reason)
        }

        // 5. Rekey 同步换钥与单边换钥失败、重放与上限检查
        run {
            val device = NoiseKeyPair.generate()
            val host = NoiseKeyPair.generate()
            val init = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Initiator(host.publicKey), device)
            val resp = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Responder { true }, host)
            resp.readMessage(init.writeMessage())
            init.readMessage(resp.writeMessage())
            val c1 = init.split()
            val c2 = resp.split()

            val first = c1.send.encrypt("before".toByteArray())
            assertArrayEquals("before".toByteArray(), c2.receive.decrypt(first))
            // 重放同一条消息失败且消耗 nonce
            val c3 = NoiseCipherState(ByteArray(32) { 1 })
            val c4 = NoiseCipherState(ByteArray(32) { 1 })
            val once = c3.encrypt("once".toByteArray())
            assertArrayEquals("once".toByteArray(), c4.decrypt(once))
            assertEquals(NoiseException.Reason.DECRYPT_FAILED, assertThrows(NoiseException::class.java) { c4.decrypt(once) }.reason)

            // 同步 rekey 成功
            c1.send.rekey()
            c2.receive.rekey()
            assertArrayEquals("after".toByteArray(), c2.receive.decrypt(c1.send.encrypt("after".toByteArray())))

            // 单边 rekey 失败
            c1.send.rekey()
            assertEquals(
                NoiseException.Reason.DECRYPT_FAILED,
                assertThrows(NoiseException::class.java) { c2.receive.decrypt(c1.send.encrypt("fail".toByteArray())) }.reason,
            )

            // 长度上限校验
            val c5 = NoiseCipherState(ByteArray(32) { 2 })
            val c6 = NoiseCipherState(ByteArray(32) { 2 })
            assertEquals(NoiseException.Reason.TOO_LONG, assertThrows(NoiseException::class.java) { c5.encrypt(ByteArray(65520)) }.reason)
            val maxSealed = c5.encrypt(ByteArray(65519))
            assertEquals(65535, maxSealed.size)
            assertEquals(65519, c6.decrypt(maxSealed).size)
        }
    }

    @Test
    fun `channel-fixtures 全部 11 组通道帧与握手夹具验证`() {
        val root = loadTestResourceJson("channel-fixtures.json")
        assertTrue(root.str("source")!!.startsWith("KettuAI/Kettu "))

        // 验证普通连接握手 + hello + welcome
        val conn = root.obj("connection")!!
        run {
            val init = NoiseHandshake(
                pattern = NoisePattern.IK,
                role = NoiseHandshake.Role.Initiator(HexCodec.decode(conn.str("hostPublic")!!)),
                staticKey = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(conn.str("deviceStatic")!!)),
                fixedEphemeral = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(conn.str("deviceEphemeral")!!)),
            )
            val msgs = conn.arr("messages")!!
            assertEquals(msgs[0].jsonPrimitive.content, HexCodec.encode(init.writeMessage()))
            assertEquals(0, init.readMessage(HexCodec.decode(msgs[1].jsonPrimitive.content)).size)
            assertEquals(conn.str("handshakeHash"), HexCodec.encode(init.handshakeHash()))

            val hello = helloMessage(ClientInfo(kind = "ios", version = "0.1.0", platform = "ios"))
            assertEquals(conn["hello"], hello)
            val ch = NoiseChannel(init.split())
            val expectedHelloFrames = conn.arr("helloFrames")!!.map { it.jsonPrimitive.content }
            assertEquals(expectedHelloFrames, ch.seal(NoiseChannel.Message.Json(hello)).map { HexCodec.encode(it) })
            val welcomeMsg = ch.open(HexCodec.decode(conn.arr("welcomeFrames")!![0].jsonPrimitive.content))
            assertEquals(NoiseChannel.Message.Json(conn["welcome"]!!), welcomeMsg)
            val parsedWelcome = Welcome.fromJson(conn["welcome"])!!
            assertEquals("Studio", parsedWelcome.name)
            assertEquals(listOf(DirectAddress("192.168.1.20", 47123)), parsedWelcome.addresses)
        }

        // 验证配对连接握手（IKpsk1）+ hello + welcome
        val pairFix = root.obj("pairing")!!
        run {
            val init = NoiseHandshake(
                pattern = NoisePattern.IKpsk1,
                role = NoiseHandshake.Role.Initiator(HexCodec.decode(conn.str("hostPublic")!!)),
                staticKey = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(conn.str("deviceStatic")!!)),
                psk = HexCodec.decode(pairFix.str("secret")!!),
                fixedEphemeral = NoiseKeyPair.fromRawPrivateKey(HexCodec.decode(conn.str("deviceEphemeral")!!)),
            )
            val msgs = pairFix.arr("messages")!!
            assertEquals(msgs[0].jsonPrimitive.content, HexCodec.encode(init.writeMessage()))
            assertEquals(0, init.readMessage(HexCodec.decode(msgs[1].jsonPrimitive.content)).size)
            assertEquals(pairFix.str("handshakeHash"), HexCodec.encode(init.handshakeHash()))
            val hello = helloMessage(
                client = ClientInfo(kind = "ios", version = "0.1.0", platform = "ios"),
                pairing = PairingDevice("iPhone", "iPhone"),
            )
            assertEquals(pairFix["hello"], hello)
            val ch = NoiseChannel(init.split())
            val expectedFrames = pairFix.arr("helloFrames")!!.map { it.jsonPrimitive.content }
            assertEquals(expectedFrames, ch.seal(NoiseChannel.Message.Json(hello)).map { HexCodec.encode(it) })
        }

        // 验证全部 11 组通道帧夹具
        val channels = root.arr("channels")!!
        assertEquals(11, channels.size)
        for (caseElem in channels) {
            val caseObj = caseElem.jsonObject
            val sendKey = HexCodec.decode(caseObj.str("sendKey")!!)
            val rekeyBytes = caseObj.int("rekeyBytes")?.toLong() ?: NoiseChannel.DEFAULT_REKEY_BYTES
            val reproducible = caseObj.bool("reproducible") == true
            val specs = caseObj.arr("messages")!!

            val expectedMessages = specs.map { spec ->
                if (spec.bool("bytes") == true) {
                    val stream = spec.long("stream")?.toUInt() ?: 0U
                    val pat = spec.int("pattern")
                    val bytes = if (pat != null) patternBytes(pat) else HexCodec.decode(spec.str("data") ?: "")
                    NoiseChannel.Message.Bytes(stream, bytes)
                } else {
                    NoiseChannel.Message.Json(spec.jsonObject["json"] ?: JsonNull)
                }
            }

            fun reproduce(): List<ByteArray> {
                val clockMs = AtomicLong(0L)
                val sender = NoiseChannel(
                    ciphers = NoiseTransportCiphers(NoiseCipherState(sendKey), NoiseCipherState(sendKey)),
                    rekeyBytes = rekeyBytes,
                    nowMs = { clockMs.get() },
                )
                val out = ArrayList<ByteArray>()
                for ((i, spec) in specs.withIndex()) {
                    spec.double("at")?.let { clockMs.set(it.toLong()) }
                    out.addAll(sender.seal(expectedMessages[i]))
                }
                return out
            }

            val framesFromFixture = caseObj.arr("frames")?.map { HexCodec.decode(it.jsonPrimitive.content) }
            val frames = framesFromFixture ?: reproduce()
            if (framesFromFixture == null) {
                val digests = caseObj.arr("frameDigests")!!.map { it.jsonPrimitive.content }
                val lengths = caseObj.arr("frameLengths")!!.map { it.jsonPrimitive.intOrNull!! }
                assertEquals(digests, frames.map { HexCodec.encode(CryptoPrimitives.sha256(it)) })
                assertEquals(lengths, frames.map { it.size })
            }

            val receiver = NoiseChannel(
                ciphers = NoiseTransportCiphers(NoiseCipherState(sendKey), NoiseCipherState(sendKey)),
                rekeyBytes = rekeyBytes,
            )
            val decoded = frames.mapNotNull { receiver.open(it) }
            assertEquals(expectedMessages, decoded, "用例失败: ${caseObj.str("name")}")

            if (reproducible) {
                val reproduced = reproduce()
                if (framesFromFixture != null) {
                    assertEquals(
                        framesFromFixture.map { HexCodec.encode(it) },
                        reproduced.map { HexCodec.encode(it) },
                        "逐字节复现失败: ${caseObj.str("name")}",
                    )
                }
            }
        }
    }

    @Test
    fun `NoiseChannel 填充档位、压缩炸弹防御、非零填充与异常帧校验`() {
        fun makePair(): Pair<NoiseTransportCiphers, NoiseChannel> {
            val k1 = NoiseKeyPair.generate()
            val k2 = NoiseKeyPair.generate()
            val i = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Initiator(k2.publicKey), k1)
            val r = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Responder { true }, k2)
            r.readMessage(i.writeMessage())
            i.readMessage(r.writeMessage())
            return i.split() to NoiseChannel(r.split())
        }

        fun craftFrame(cipher: NoiseCipherState, flags: Int, payload: ByteArray, lengthOverride: Int? = null): ByteArray {
            val frame = ByteArray(NoiseChannel.paddedSize(payload.size + 3))
            val len = lengthOverride ?: payload.size
            frame[0] = flags.toByte()
            frame[1] = ((len ushr 8) and 0xff).toByte()
            frame[2] = (len and 0xff).toByte()
            payload.copyInto(frame, 3)
            return cipher.encrypt(frame)
        }

        // 填充档位验证
        run {
            val (ciphers, _) = makePair()
            val ch = NoiseChannel(ciphers)
            for (size in listOf(256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65519)) {
                val frames = ch.seal(NoiseChannel.Message.Bytes(1U, patternBytes(size - 3 - 4)))
                assertEquals(listOf(size + 16), frames.map { it.size })
            }
        }

        // 解压炸弹超过 32 MiB 立即拒绝
        run {
            val (dev, host) = makePair()
            val huge = ("\"" + "a".repeat(NoiseChannel.MAX_MESSAGE) + "\"").toByteArray(Charsets.UTF_8)
            val deflated = RawDeflate.deflate(huge)
            assertTrue(deflated.size < NoiseChannel.MAX_PAYLOAD)
            val ex = assertThrows(NoiseChannel.Failure::class.java) {
                host.open(craftFrame(dev.send, NoiseChannel.DEFLATED_KIND, deflated))
            }
            assertEquals(NoiseChannel.Failure.Reason.TOO_LONG, ex.reason)
        }

        // 非零填充拒绝
        run {
            val (dev, host) = makePair()
            val frame = ByteArray(256)
            byteArrayOf(2, 0, 5, 0, 0, 0, 1, 9).copyInto(frame)
            frame[255] = 1
            val ex = assertThrows(NoiseChannel.Failure::class.java) {
                host.open(dev.send.encrypt(frame))
            }
            assertEquals(NoiseChannel.Failure.Reason.PADDING_NOT_ZERO, ex.reason)
        }

        // 未知标志与非法 UTF-8 / 非法 JSON 拒绝
        for (badFlags in listOf(0b11, 0b100, 0b1010_0000)) {
            val (dev, host) = makePair()
            val ex = assertThrows(NoiseChannel.Failure::class.java) {
                host.open(craftFrame(dev.send, badFlags, patternBytes(8)))
            }
            assertEquals(NoiseChannel.Failure.Reason.UNKNOWN_FLAGS, ex.reason)
        }
        run {
            val (dev, host) = makePair()
            val ex = assertThrows(NoiseChannel.Failure::class.java) {
                host.open(craftFrame(dev.send, NoiseChannel.JSON_KIND, byteArrayOf(0x22, 0xff.toByte(), 0x22)))
            }
            assertEquals(NoiseChannel.Failure.Reason.NOT_JSON, ex.reason)
        }
        run {
            val (dev, host) = makePair()
            val ex = assertThrows(NoiseChannel.Failure::class.java) {
                host.open(craftFrame(dev.send, NoiseChannel.JSON_KIND, "{nope".toByteArray()))
            }
            assertEquals(NoiseChannel.Failure.Reason.NOT_JSON, ex.reason)
        }

        // 帧解密失败后通道永久结束
        run {
            val (dev, host) = makePair()
            val sender = NoiseChannel(dev)
            val f1 = flipByte(sender.seal(NoiseChannel.Message.Json(JsonPrimitive(1)))[0], 20)
            val f2 = sender.seal(NoiseChannel.Message.Json(JsonPrimitive(2)))[0]
            assertThrows(NoiseException::class.java) { host.open(f1) }
            assertEquals(NoiseChannel.Failure.Reason.ENDED, assertThrows(NoiseChannel.Failure::class.java) { host.open(f2) }.reason)
        }
    }

    @Test
    fun `TcpTransport 回环收发测试（默认 2 字节大端与可选 4 字节大端）`() = runBlocking {
        for (headerBytes in listOf(2, 4)) {
            val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
            try {
                val acceptJob = async { TcpTransport.wrap(server.accept(), headerBytes = headerBytes) }
                val client = TcpTransport.connect(DirectAddress("127.0.0.1", server.localPort), headerBytes = headerBytes)
                val peer = acceptJob.await()
                try {
                    val payload = patternBytes(4096)
                    client.send(payload)
                    assertArrayEquals(payload, peer.receive())
                    peer.send("pong".toByteArray())
                    assertArrayEquals("pong".toByteArray(), client.receive())
                    client.drained(1024)
                } finally {
                    client.close()
                    peer.close()
                }
            } finally {
                server.close()
            }
        }
    }
}
