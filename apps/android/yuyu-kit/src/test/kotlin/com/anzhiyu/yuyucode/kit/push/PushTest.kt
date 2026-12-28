package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.loadTestResourceJson
import java.io.File
import java.nio.file.Files

class PushTest {
    @Test
    fun `subscription alerts are an optional per-computer boolean`() {
        assertNull(NotificationChoices().subscriptionExpiry)
        assertEquals(emptyMap<String, Any>(), NotificationChoices.parsePartial(jsonObj()))
        for (enabled in listOf(true, false)) {
            val choices = jsonObj("subscriptionExpiry" to enabled)
            assertEquals(choices, NotificationsUpdate(subscriptionExpiry = enabled).toJson()["choices"])
            assertEquals(enabled, YuyuJson.decodeFromJsonElement(NotificationChoices.serializer(), choices).subscriptionExpiry)
            assertEquals(mapOf("subscriptionExpiry" to enabled), NotificationChoices.parsePartial(choices))
        }
        assertNull(NotificationChoices.parsePartial(jsonObj("subscriptionExpiry" to "false")))
        assertNull(NotificationChoices.parsePartial(jsonObj("subscriptionExpiry" to 1)))
        assertEquals(jsonObj("planLimits" to false), NotificationsUpdate(planLimits = false).toJson()["choices"])
    }

    @Test
    fun `subscription notices route without a session and never show account addresses`() {
        val host = Relay.hostId(ByteArray(32) { 3 })
        fun alert(level: String, vararg extra: Pair<String, Any?>) = PushContent.fromJson(jsonObj(
            "v" to 1, "host" to host, "hostName" to "Studio", "at" to 1000, "tag" to "one",
            "kind" to "subscription-expiry", "key" to "opaque", "level" to level, *extra,
        ))
        assertNull(alert("other"))
        val single = requireNotNull(alert("stopped", "agentId" to "claude-code",
            "title" to "Private user@example.invalid", "body" to "user@example.invalid"))
        val shown = requireNotNull(PushPresentation.from(single))
        assertFalse("@" in shown.title + shown.body)
        assertTrue(shown.immediate)
        val first = NotificationChoices(subscriptionExpiry = true)
        val other = NotificationChoices(subscriptionExpiry = false)
        val visible = single.copy(title = "Studio plan stopped", body = "Check the payment.")
        assertNull(PushPresentation.subscription(visible, other, away = true))
        assertNull(PushPresentation.subscription(visible, first, away = false))
        assertEquals("Subscription expiry · Studio", PushPresentation.subscription(visible, first, true)?.subtitle)
        assertEquals("Studio", PushPresentation.subscription(visible, first.copy(details = false), true)?.subtitle)
        assertNull(requireNotNull(PushNotice.fromUserInfo(shown.notice.toUserInfo())).agentId)
        assertNull(shown.notice.sessionId)
        val merged = requireNotNull(alert("soon", "keys" to listOf("a", "b")))
        val hidden = requireNotNull(PushPresentation.from(merged))
        assertFalse(hidden.immediate)
        assertEquals("Subscription expiry", hidden.title)
        assertEquals("A subscription needs your attention.", hidden.body)
        assertNull(requireNotNull(PushNotice.fromUserInfo(hidden.notice.toUserInfo())).agentId)
    }

    @Test
    fun `an old subscription tap cannot follow an agent to another account`() {
        val host = Relay.hostId(ByteArray(32) { 3 })
        val saved = jsonObj(
            "host" to host, "hostName" to "Studio", "tag" to "one",
            "kind" to "SUBSCRIPTION_EXPIRY", "agentId" to "codex",
        )
        val tap = requireNotNull(PushNotice.fromUserInfo(mapOf(PushNotice.USER_INFO_KEY to saved.toString())))
        assertEquals(host, tap.host)
        assertEquals(PushNotice.Kind.SUBSCRIPTION_EXPIRY, tap.kind)
        assertNull(tap.agentId)
        val limit = PushNotice(host, "Studio", "two", PushNotice.Kind.PLAN_LIMIT, agentId = "codex")
        assertEquals(limit, PushNotice.fromUserInfo(limit.toUserInfo()))
    }

    @Test
    fun `only a fresh single alert can match the current account of its paired computer`() {
        val first = KnownHost("Studio", ByteArray(32) { 1 }, signingKey = ByteArray(32) { 2 })
        val second = KnownHost("Studio", ByteArray(32) { 3 }, signingKey = ByteArray(32) { 4 })
        val paired = PushHosts.fromKnownHosts(listOf(first, second))
        val host = paired.hosts.last().id
        // The host hashes JSON.stringify(["subscription-expiry", "profile", planAccountKey]).
        val input = """["subscription-expiry","profile","codex\n#sample-one"]"""
        val route = HexCodec.encode(CryptoPrimitives.sha256(input.toByteArray()).copyOf(16))
        val key = "e".repeat(32)
        fun tap(vararg fields: Pair<String, Any?>): PushNotice {
            val payload = jsonObj(
                "v" to 1, "host" to host, "hostName" to "Studio", "at" to 1000, "tag" to "one",
                "kind" to "subscription-expiry", "key" to key, "level" to "soon",
                "agentId" to "codex", "route" to route, *fields,
            )
            val content = requireNotNull(PushContent.fromJson(payload))
            val notice = requireNotNull(PushNotice.from(content))
            assertFalse(route in content.toString() + notice.toString())
            assertNull(notice.agentId)
            return requireNotNull(PushNotice.fromUserInfo(notice.toUserInfo())).also { assertEquals(notice, it) }
        }
        val usage = PushNotice.SubscriptionTarget(second.id, null)
        val detail = PushNotice.SubscriptionTarget(second.id, "codex")
        val single = tap()
        fun resolve(notice: PushNotice, now: Long = 1001) = notice.subscriptionTarget(paired, now) { id, agent ->
            assertEquals(second.id, id)
            assertEquals("codex", agent)
            "codex\n#sample-one"
        }
        assertEquals(detail, resolve(single))
        assertEquals(usage, single.subscriptionTarget(paired, 1001) { _, _ -> "codex\n#sample-two" })
        assertEquals(usage, single.subscriptionTarget(paired, 1001) { _, _ -> null })
        assertEquals(usage, resolve(single, 999))
        assertEquals(usage, resolve(single, 601_000))
        val stopped = tap("level" to "stopped")
        assertEquals(detail, resolve(stopped, 601_000))
        assertEquals(usage, resolve(stopped, 3_601_000))
        assertEquals(usage.copy(hostId = first.id), resolve(single.copy(host = paired.hosts.first().id)))
        for (hosts in listOf(listOf(first), listOf(second, second), listOf(second.copy(wasRemoved = true)))) {
            assertNull(single.subscriptionTarget(PushHosts.fromKnownHosts(hosts), 1001) { _, _ -> error("Unpaired") })
        }
        for (invalid in listOf(
            "route" to "x".repeat(32), "route" to route.uppercase(), "route" to 42,
            "key" to "legacy", "agentId" to "", "agentId" to "test@example.invalid",
            "keys" to emptyList<String>(), "keys" to listOf(key), "keys" to listOf(key, "d".repeat(32)),
        )) {
            assertEquals(usage, resolve(tap(invalid)))
        }
        val saved = YuyuJson.parseToJsonElement(single.toUserInfo().getValue(PushNotice.USER_INFO_KEY)).jsonObject
        for (extra in listOf(jsonObj("keys" to listOf(key)), jsonObj("agentId" to "codex"))) {
            val mixed = JsonObject(saved + extra)
            val tap = requireNotNull(PushNotice.fromUserInfo(mapOf(PushNotice.USER_INFO_KEY to mixed.toString())))
            assertNull(tap.agentId)
            assertEquals(usage, resolve(tap))
        }
    }

    @Test
    fun `subscription routing metadata stays out of notification text and diagnostics`() {
        val route = "abcdefab".repeat(4)
        val payload = jsonObj(
            "v" to 1, "host" to Relay.hostId(ByteArray(32) { 5 }), "hostName" to route,
            "at" to 1000, "tag" to "alert", "kind" to "subscription-expiry", "level" to "stopped",
            "key" to "b".repeat(32), "route" to route, "agentId" to "codex",
            "title" to "Plan $route", "body" to "acct_sample",
        )
        val content = requireNotNull(PushContent.fromJson(payload))
        val shown = requireNotNull(PushPresentation.from(content))
        val diagnostics = content.toString() + shown.toString()
        assertFalse(route in diagnostics)
        assertFalse("acct_sample" in diagnostics)
        val extras = shown.notice.toUserInfo()
        val malformed = extras.mapValues { (_, data) -> data.replace(route, "test@example.invalid") }
        val restored = requireNotNull(PushNotice.fromUserInfo(malformed))
        assertNull(restored.agentId)
        assertFalse("test@example.invalid" in restored.toUserInfo().toString())
    }

    @Test
    fun `push-vectors 端到端加密信封、密钥派生、标签与请求签名标准向量全通过`() {
        val root = loadTestResourceJson("push-vectors.json")
        assertTrue(root.str("source")!!.startsWith("KettuAI/Kettu "))

        val keysObj = root.obj("keys")!!
        val hostSeed = Base64Url.decode(keysObj.str("hostSeed")!!)!!
        val hostPublicKey = Base64Url.decode(keysObj.str("hostPublicKey")!!)!!
        val hostId = keysObj.str("hostId")!!
        val device = NoiseKeyPair.fromRawPrivateKey(Base64Url.decode(keysObj.str("devicePrivateKey")!!)!!)
        val ephemeral = NoiseKeyPair.fromRawPrivateKey(Base64Url.decode(keysObj.str("ephemeralPrivateKey")!!)!!)

        assertArrayEquals(hostPublicKey, CryptoPrimitives.ed25519PublicKey(hostSeed))
        assertEquals(hostId, Relay.hostId(hostPublicKey))
        assertArrayEquals(Base64Url.decode(keysObj.str("devicePublicKey")!!)!!, device.publicKey)
        assertArrayEquals(Base64Url.decode(keysObj.str("ephemeralPublicKey")!!)!!, ephemeral.publicKey)

        // 1. tags 向量验证
        val tagsObj = root.obj("tags")!!
        for ((subject, expectedTag) in tagsObj) {
            assertEquals(expectedTag.jsonPrimitive.content, PushCrypto.pushTag(device.publicKey, hostId, subject))
        }

        // 2. sealed 全部 3 组加密信封解密、中间值与结构化解析验证
        val opener = PushOpener(deviceKey = device, hostKeys = mapOf(hostId to hostPublicKey))
        val sealedVectors = root.arr("sealed")!!
        assertEquals(3, sealedVectors.size)
        for (vec in sealedVectors) {
            val name = vec.str("name")!!
            val envelopeB64 = vec.str("envelope")!!
            val envelopeBytes = Base64Url.decode(envelopeB64)!!
            assertArrayEquals(ephemeral.publicKey, envelopeBytes.copyOfRange(1, 33))

            val (derivedKey, derivedNonce) = PushCrypto.keys(
                shared = Base64Url.decode(vec.str("shared")!!)!!,
                ephemeral = ephemeral.publicKey,
                devicePublicKey = device.publicKey,
            )
            assertArrayEquals(Base64Url.decode(vec.str("key")!!)!!, derivedKey)
            assertArrayEquals(Base64Url.decode(vec.str("nonce")!!)!!, derivedNonce)

            val opened = PushCrypto.open(envelopeBytes, device)
            assertNotNull(opened, name)
            opened!!
            assertArrayEquals(vec.str("body")!!.toByteArray(Charsets.UTF_8), opened.body)
            assertArrayEquals(Base64Url.decode(vec.str("signature")!!)!!, opened.signature)
            assertArrayEquals(Base64Url.decode(vec.str("signed")!!)!!, opened.signed)
            assertTrue(PushCrypto.verify(opened, hostPublicKey))

            // 反向重新加密应逐字节复现 envelope
            val resealed = PushCrypto.seal(opened.body, device.publicKey, hostSeed, ephemeral)
            assertEquals(envelopeB64, Base64Url.encode(resealed))

            val content = opener.open(envelopeB64)
            assertNotNull(content, name)
            content!!
            val expectedJson = vec.obj("content")!!
            assertEquals(hostId, content.host)
            assertEquals(expectedJson.str("hostName"), content.hostName)
            assertEquals(expectedJson.str("tag"), content.tag)
            assertEquals(expectedJson.double("at")!!.toLong(), content.atMs)
            assertEquals(expectedJson.str("title"), content.title)
            assertEquals(expectedJson.str("body"), content.body)
            assertEquals(expectedJson.str("sessionId"), content.sessionId)

            when (val k = content.kind) {
                is PushContent.Kind.Permission -> {
                    assertEquals("permission", expectedJson.str("kind"))
                    assertEquals("req-7", k.requestId)
                    assertEquals("allow", k.actions?.allow?.optionId)
                    assertEquals("Allow", k.actions?.allow?.label)
                    assertEquals("reject", k.actions?.deny?.optionId)
                    val pres = PushPresentation.from(content)!!
                    assertEquals("Fix the login form · Studio", pres.title)
                    assertEquals("Wants to run pnpm test", pres.body)
                    assertEquals(PushNotice.PERMISSION_CATEGORY, pres.category)
                    assertEquals(pres.notice, PushNotice.fromUserInfo(pres.notice.toUserInfo()))
                }
                is PushContent.Kind.Withdraw -> {
                    assertEquals("withdraw", expectedJson.str("kind"))
                    assertNull(PushPresentation.from(content))
                }
                is PushContent.Kind.Waiting -> {
                    assertEquals("waiting", expectedJson.str("kind"))
                    assertEquals(2, k.count)
                    assertNull(PushPresentation.from(content))
                }
                else -> error("非预期类型: $k")
            }
        }

        // 3. 网关请求签名验证
        val reqObj = root.obj("request")!!
        val reqText = PushCrypto.pushRequestText(reqObj.str("origin")!!, reqObj.str("id")!!, reqObj.str("body")!!)
        assertEquals(reqObj.str("text"), reqText.toString(Charsets.UTF_8))
        val reqSig = Base64Url.decode(reqObj.str("signature")!!)!!
        assertTrue(PushCrypto.verifyPushRequest(reqObj.str("origin")!!, reqObj.str("id")!!, reqObj.str("body")!!, hostPublicKey, reqSig))

        // 4. requests / targets / choices 全部正反例校验
        val requests = root.obj("requests")!!
        for (valid in requests.arr("valid")!!) {
            assertNotNull(PushRequestParser.parse(valid.jsonPrimitive.content))
        }
        for (invalid in requests.arr("invalid")!!) {
            assertNull(PushRequestParser.parse(invalid.jsonPrimitive.content))
        }

        val targets = root.obj("targets")!!
        for (valid in targets.arr("valid")!!) {
            val parsed = PushTarget.fromJson(valid)
            assertNotNull(parsed)
            assertEquals(valid, parsed!!.toJson())
        }
        for (invalid in targets.arr("invalid")!!) {
            assertNull(PushTarget.fromJson(invalid))
        }

        val choices = root.obj("choices")!!
        for (valid in choices.arr("valid")!!) {
            assertNotNull(NotificationChoices.parsePartial(valid))
        }
        for (invalid in choices.arr("invalid")!!) {
            assertNull(NotificationChoices.parsePartial(invalid))
        }
    }

    @Test
    fun `推送安全防御：篡改、错设备密钥、错签名公钥、未知 kind 与结构化多类型解析`() {
        val hostSeed = CryptoPrimitives.randomBytes(32)
        val hostPublicKey = CryptoPrimitives.ed25519PublicKey(hostSeed)
        val hostId = Relay.hostId(hostPublicKey)
        val device = NoiseKeyPair.generate()
        val opener = PushOpener(device, mapOf(hostId to hostPublicKey))

        fun sealContent(obj: JsonObject, signerSeed: ByteArray = hostSeed): String {
            val bytes = YuyuJson.encodeToString(JsonObject.serializer(), obj).toByteArray(Charsets.UTF_8)
            return Base64Url.encode(PushCrypto.seal(bytes, device.publicKey, signerSeed))
        }

        fun base(kind: String, vararg extra: Pair<String, Any?>): JsonObject = jsonObj(
            "v" to 1,
            "host" to hostId,
            "hostName" to "Studio",
            "at" to 1762560000000L,
            "tag" to "tag-1",
            "title" to "测试标题",
            "body" to "测试正文",
            "kind" to kind,
            *extra,
        )

        // 覆盖全部推送类型：授权、一轮结束、出错、Routine、需求、套餐限额、更新、同账号设备加入请求
        val otherSeed = CryptoPrimitives.randomBytes(32)
        val otherPublicKey = CryptoPrimitives.ed25519PublicKey(otherSeed)
        val otherId = Relay.hostId(otherPublicKey)
        val subscriptionOpener = PushOpener(device,
            mapOf(hostId to hostPublicKey, otherId to otherPublicKey), subscriptions = true)
        val expiry = sealContent(base("subscription-expiry", "level" to "soon", "key" to "a", "agentId" to "a1"))
        assertNotNull(subscriptionOpener.open(expiry))
        assertNull(subscriptionOpener.open(expiry))
        fun otherAlert(key: String) = sealContent(base("subscription-expiry",
            "host" to otherId, "key" to key, "level" to "soon", "agentId" to "b1"), otherSeed)
        assertNull(subscriptionOpener.open(otherAlert("a")))
        val otherNotice = requireNotNull(PushNotice.from(requireNotNull(subscriptionOpener.open(otherAlert("b")))))
        val paired = KnownHost("Studio", ByteArray(32) { 1 }, signingKey = hostPublicKey)
        val second = KnownHost("Studio", ByteArray(32) { 2 }, signingKey = otherPublicKey)
        val targets = PushHosts.fromKnownHosts(listOf(paired, second))
        assertEquals(second.id, targets.host(otherNotice.host)?.appId)
        assertNull(otherNotice.agentId)
        assertNull(PushHosts.fromKnownHosts(listOf(paired, second.copy(wasRemoved = true))).host(otherNotice.host))
        assertNull(PushOpener(device, mapOf(hostId to hostPublicKey), subscriptions = false).open(expiry))
        val turnEnded = opener.open(sealContent(base("turn-ended", "sessionId" to "s-1")))!!
        assertEquals(PushContent.Kind.TurnEnded("s-1"), turnEnded.kind)
        assertEquals(PushNotice.Kind.TURN_ENDED, PushPresentation.from(turnEnded)?.notice?.kind)

        val err = opener.open(sealContent(base("error", "sessionId" to "s-2")))!!
        assertEquals(PushContent.Kind.Error("s-2"), err.kind)
        assertEquals(PushNotice.Kind.ERROR, PushPresentation.from(err)?.notice?.kind)

        val routineEnd = opener.open(sealContent(base("routine-ended", "sessionId" to "s-3")))!!
        assertEquals(PushContent.Kind.RoutineEnded("s-3"), routineEnd.kind)

        val routinePaused = opener.open(sealContent(base("routine-paused", "agentId" to "claude-code")))!!
        assertEquals(PushContent.Kind.RoutinePaused("claude-code"), routinePaused.kind)

        val task = opener.open(sealContent(base("task-waiting", "taskId" to "task-9", "sessionId" to "s-9")))!!
        assertEquals(PushContent.Kind.Task("task-9", "s-9", "waiting"), task.kind)
        assertEquals(PushNotice.Kind.TASK, PushPresentation.from(task)?.notice?.kind)

        val planLimit = opener.open(
            sealContent(base("plan-limit", "agentId" to "codex", "label" to "5h", "percent" to 90, "resetsAt" to 1762570000000L)),
        )!!
        assertEquals(PushContent.Kind.Limit("codex", "5h", 1762570000000L, 90, isAlert = true), planLimit.kind)
        assertEquals(PushNotice.Kind.PLAN_LIMIT, PushPresentation.from(planLimit)?.notice?.kind)

        val update = opener.open(sealContent(base("update-ready", "version" to "0.2.0")))!!
        assertEquals(PushContent.Kind.Update("0.2.0"), update.kind)
        assertEquals(PushNotice.Kind.UPDATE, PushPresentation.from(update)?.notice?.kind)

        val discovery = opener.open(
            sealContent(base("discovery-request", "requestId" to "disc-1", "deviceName" to "Pixel", "deviceModel" to "Pixel 9", "code" to "123456")),
        )!!
        assertEquals(PushContent.Kind.DiscoveryRequest("disc-1", "Pixel", "Pixel 9", "123456"), discovery.kind)
        assertEquals(PushNotice.Kind.DISCOVERY_REQUEST, PushPresentation.from(discovery)?.notice?.kind)

        // 安全防御：其他设备无法解密
        val sealedValid = sealContent(base("turn-ended", "sessionId" to "s-1"))
        assertNull(PushOpener(NoiseKeyPair.generate(), mapOf(hostId to hostPublicKey)).open(sealedValid))
        // 陌生主机签名拒绝
        assertNull(opener.open(sealContent(base("turn-ended", "sessionId" to "s-1"), signerSeed = CryptoPrimitives.randomBytes(32))))
        // 篡改密文字节拒绝
        val rawEnv = Base64Url.decode(sealedValid)!!
        rawEnv[40] = (rawEnv[40].toInt() xor 1).toByte()
        assertNull(opener.open(Base64Url.encode(rawEnv)))
        // 未知 kind 与版本 v=2 拒绝
        assertNull(opener.open(sealContent(base("something-unknown", "sessionId" to "s-1"))))
        assertNull(opener.open(sealContent(jsonObj("v" to 2, "host" to hostId, "hostName" to "Studio", "at" to 1, "tag" to "t", "kind" to "turn-ended", "sessionId" to "s-1"))))

        // PushHosts 持久化与构建 Opener
        val dir = Files.createTempDirectory("kettu-push-hosts").toFile()
        val file = File(dir, "push-hosts.json")
        try {
            val known = KnownHost(
                name = "Studio",
                publicKey = NoiseKeyPair.generate().publicKey,
                signingKey = hostPublicKey,
            )
            val pushHosts = PushHosts.fromKnownHosts(listOf(known))
            pushHosts.saveTo(file)
            val loaded = PushHosts.readFrom(file)!!
            assertNotNull(loaded.opener(device).open(sealedValid))
        } finally {
            dir.deleteRecursively()
        }
    }
}
