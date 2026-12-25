package com.anzhiyu.yuyucode.kit.teamcrypto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.bouncycastle.crypto.hpke.HPKE
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.util.concurrent.Callable
import java.util.concurrent.Executors

@Serializable
private data class Suite1Vector(
    val name: String,
    val kind: String,
    val input: Map<String, String>,
    val output: Map<String, String> = emptyMap(),
    val expect: String,
)

class TeamCryptoVectorsTest {

    companion object {
        private const val SUITE1_RESOURCE = "team-crypto/suite1.json"
        private const val EXPECTED_SHA256 = "01502d9849aa9984aacb35871b01003ed2b81581d30639ee4ca1d292ec491131"
        private const val SCAN_RESOURCE = "team-crypto/scan.json"
        private const val SCAN_SHA256 = "636eb18396f5935a420c08822c58c49c0bbeeb127f8a769e490d77660ff1a379"
        private const val CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

        private fun resource(name: String): ByteArray {
            val stream = Thread.currentThread().contextClassLoader.getResourceAsStream(name)
                ?: error("Missing test vector resource: $name")
            return stream.use { it.readBytes() }
        }

        private val sourceBytes: ByteArray by lazy { resource(SUITE1_RESOURCE) }

        private val vectors: List<Suite1Vector> by lazy {
            Json.decodeFromString<List<Suite1Vector>>(sourceBytes.toString(Charsets.UTF_8))
        }

        private val byName: Map<String, Suite1Vector> by lazy {
            vectors.associateBy { it.name }
        }
    }

    private val stateCache = HashMap<String, ChainState>()

    private fun hex(b: ByteArray): String = TeamSuite.hexEncode(b)
    private fun raw(s: String): ByteArray = TeamSuite.hexDecode(s)
    private fun opt(map: Map<String, String>, key: String): String? = map[key]?.takeIf { it.isNotEmpty() }

    private fun snapshot(name: String): ChainState {
        stateCache[name]?.let { return it }
        val v = byName.getValue(name)
        val i = v.input
        val prev = opt(i, "prev")?.let { snapshot(it) } ?: TeamChain.initial(
            Scope(
                instance = raw(i.getValue("instance")),
                team = raw(i.getValue("group")),
                project = opt(i, "project")?.let(::raw),
            ),
            mode = if (i["mode"] == "1") 1 else 2,
        )
        val next = TeamChain.receive(
            b = prev,
            record = TeamSuite.parseSigned(raw(i.getValue("signed"))),
            receipt = raw(i.getValue("receipt")),
            publicKeys = listOf(raw(i.getValue("server"))),
            team = opt(i, "team")?.let(::snapshot),
        )
        stateCache[name] = next
        return next
    }

    // Test-only exact RFC 9180 seal/open with fixed ephemeral keypair from the corpus.
    private fun exactSeal(i: Map<String, String>, plain: ByteArray, info: ByteArray) {
        val ek = raw(i.getValue("ek"))
        val sk = raw(i.getValue("sk"))
        val recipientPk = TeamSuite.x25519PublicKey(sk)
        val aad = raw(i["aad"] ?: "")
        val hpkeSend = HPKE(HPKE.mode_base, HPKE.kem_X25519_SHA256, HPKE.kdf_HKDF_SHA256, HPKE.aead_AES_GCM256)
        val sender = hpkeSend.setupBaseS(
            hpkeSend.deserializePublicKey(recipientPk),
            info,
            hpkeSend.deserializePrivateKey(ek, null),
        )
        val sealed = TeamSuite.concat(sender.encapsulation, sender.seal(aad, plain))
        assertEquals(i.getValue("sealed"), hex(sealed))
        val hpkeRecv = HPKE(HPKE.mode_base, HPKE.kem_X25519_SHA256, HPKE.kdf_HKDF_SHA256, HPKE.aead_AES_GCM256)
        val receiver = hpkeRecv.setupBaseR(
            sealed.copyOfRange(0, 32),
            hpkeRecv.deserializePrivateKey(sk, null),
            info,
        )
        val opened = receiver.open(aad, sealed.copyOfRange(32, sealed.size))
        assertArrayEquals(plain, opened)
    }

    // Test-only Shamir share parser and GF(256) 2-of-3 Lagrange combiner matching privy-io/shamir-secret-sharing.
    private fun parseOfflineShare(s: String, expectedIdHex: String): ByteArray {
        val err3 = assertThrows(TeamCryptoException::class.java) { TeamIdentity.decodeCode(s, 3) }
        assertEquals(ProtocolReason.OFFLINE_ONLY, err3.reason)
        val err4 = assertThrows(TeamCryptoException::class.java) { TeamIdentity.decodeCode(s, 4) }
        assertEquals(ProtocolReason.OFFLINE_ONLY, err4.reason)

        protocolCheck(s.length == 68 && s.startsWith("YCRS"))
        val data = ByteArray(40)
        var bits = 0
        var acc = 0
        var pos = 0
        for (idx in 4 until s.length) {
            val v = CROCKFORD_ALPHABET.indexOf(s[idx])
            protocolCheck(v >= 0)
            acc = (acc shl 5) or v
            bits += 5
            if (bits >= 8) {
                bits -= 8
                data[pos++] = ((acc ushr bits) and 0xFF).toByte()
                acc = acc and ((1 shl bits) - 1)
            }
        }
        val checksum = TeamSuite.digest("recovery-share", data.copyOfRange(0, 38)).copyOfRange(0, 2)
        protocolCheck(
            (data[0].toInt() and 0xFF) == 18 &&
                hex(data.copyOfRange(1, 5)) == expectedIdHex.substring(0, 8) &&
                TeamSuite.equalConstantTime(data.copyOfRange(38, 40), checksum),
        )
        return data.copyOfRange(5, 38)
    }

    private fun gfMul(aIn: Int, bIn: Int): Int {
        var a = aIn and 0xFF
        var b = bIn and 0xFF
        var res = 0
        repeat(8) {
            if ((b and 1) != 0) res = res xor a
            val hi = a and 0x80
            a = (a shl 1) and 0xFF
            if (hi != 0) a = a xor 0x1B
            b = b ushr 1
        }
        return res
    }

    private fun gfInv(a: Int): Int {
        for (x in 1..255) {
            if (gfMul(a, x) == 1) return x
        }
        error("No GF(256) inverse for $a")
    }

    private fun combineTwoShares(s1: ByteArray, s2: ByteArray): ByteArray {
        protocolCheck(s1.size == 33 && s2.size == 33)
        val x1 = s1[32].toInt() and 0xFF
        val x2 = s2[32].toInt() and 0xFF
        protocolCheck(x1 != x2)
        val denom = gfInv(x1 xor x2)
        val l1 = gfMul(x2, denom)
        val l2 = gfMul(x1, denom)
        return ByteArray(32) { idx ->
            (gfMul(s1[idx].toInt() and 0xFF, l1) xor gfMul(s2[idx].toInt() and 0xFF, l2)).toByte()
        }
    }

    private data class ReplayedHistories(
        val project: List<VerifiedCommit>,
        val team: List<VerifiedCommit>,
    )

    // Replay both chains from genesis, independent of the snapshot cache.
    // Project-first fetches the referenced team prefix before each project row.
    private fun replayHistories(input: Map<String, String>, projectFirst: Boolean = false): ReplayedHistories {
        val project = ArrayList<VerifiedCommit>()
        val team = ArrayList<VerifiedCommit>()
        val teamNames = input.getValue("teamHistory").split(",")
        val teams = ArrayList<ChainState>()
        var state: ChainState? = null

        fun read(name: String, prev: ChainState?, ref: ChainState?): Pair<ChainState, VerifiedCommit> {
            val i = byName.getValue(name).input
            val signed = TeamSuite.parseSigned(raw(i.getValue("signed")))
            val commit = TeamCommitCodec.parseCommit(signed.body)
            val before = prev ?: TeamChain.initial(
                Scope(
                    instance = raw(i.getValue("instance")),
                    team = raw(i.getValue("group")),
                    project = opt(i, "project")?.let(::raw),
                ),
                mode = if (i["mode"] == "1") 1 else 2,
            )
            val after = TeamChain.receive(before, signed, raw(i.getValue("receipt")), listOf(raw(i.getValue("server"))), ref)
            val author = ref?.devices?.get(hex(commit.signer))
            val row = VerifiedCommit(
                commit = commit,
                hash = after.head!!.hash,
                account = author?.account?.takeIf { it.isNotEmpty() }?.let(::raw),
            )
            return after to row
        }

        fun syncTeam(length: Int) {
            while (teams.size < length) {
                val (after, row) = read(teamNames[teams.size], teams.lastOrNull(), null)
                teams.add(after)
                team.add(row)
            }
        }

        if (!projectFirst) syncTeam(teamNames.size)
        for (name in input.getValue("history").split(",")) {
            val i = byName.getValue(name).input
            val ref = teamNames.indexOf(i.getValue("team"))
            protocolCheck(ref >= 0, ProtocolReason.SYNC_REQUIRED)
            syncTeam(ref + 1)
            val (after, row) = read(name, state, teams[ref])
            state = after
            project.add(row)
            if (
                projectFirst ||
                team.all { t ->
                    t.commit.anchors.all { a ->
                        !TeamSuite.equalConstantTime(a.project, row.commit.project!!) ||
                            a.head.seq < project.size.toLong()
                    }
                }
            ) {
                TeamLocal.effective(project, team)
            }
        }
        syncTeam(teamNames.size)
        return ReplayedHistories(project, team)
    }

    private fun runVector(v: Suite1Vector) {
        val i = v.input
        val o = v.output
        fun read(k: String): ByteArray = raw(i.getValue(k))
        fun signed(): SignedRecord = TeamSuite.parseSigned(read("signed"))

        when (v.kind) {
            "verify" -> {
                protocolCheck(TeamSuite.verify(read("key"), read("msg"), read("sig")), ProtocolReason.INVALID_SIGNATURE)
            }
            "signKey" -> {
                protocolCheck(TeamSuite.validSigningKey(read("key")))
            }
            "kem" -> {
                protocolCheck(TeamSuite.validKemKey(read("key")))
            }
            "recipients" -> {
                val ids = TeamCbor.list(TeamCbor.decode(read("ids"))).map { TeamCbor.bytes(it, 16) }
                val actualHash = hex(TeamSuite.recipientsHash(ids))
                if (v.expect == "ok") assertEquals(o.getValue("hash"), actualHash)
            }
            "cbor" -> {
                TeamCbor.decode(read("raw"), allowText = i["text"] == "true")
            }
            "hpke" -> {
                exactSeal(i, raw(o.getValue("plain")), read("info"))
            }
            "envelope" -> {
                val ctx = EnvelopeContext(
                    scope = Scope(
                        instance = read("instance"),
                        team = read("team"),
                        project = opt(i, "project")?.let(::raw),
                    ),
                    epoch = i.getValue("epoch").toLong(),
                    recipient = read("recipient"),
                    check = read("check"),
                )
                val sk = read("sk")
                val key = TeamEnvelope.openEnvelope(ctx, sk, read("sealed"))
                if (v.expect != "ok") return
                assertEquals(o.getValue("plain"), hex(key))
                assertEquals(o.getValue("info"), hex(TeamEnvelope.envelopeInfo(ctx)))
                assertArrayEquals(ctx.check, TeamSuite.keyCheck(ctx.scope, ctx.epoch, key))
                exactSeal(i, key, TeamEnvelope.envelopeInfo(ctx))
                val resealed = TeamEnvelope.sealEnvelope(ctx, TeamSuite.x25519PublicKey(sk), key)
                assertArrayEquals(key, TeamEnvelope.openEnvelope(ctx, sk, resealed))
            }
            "derive" -> {
                val k = TeamIdentity.recovery(read("seed"), i.getValue("kind").toInt())
                if (v.expect != "ok") return
                assertEquals(o.getValue("sign"), hex(k.sign))
                assertEquals(o.getValue("kem"), hex(k.kem))
                assertEquals(o.getValue("id"), hex(TeamSuite.deviceId(k.keys())))
                assertEquals(o.getValue("fingerprint"), TeamIdentity.fingerprint(k.keys()))
            }
            "code" -> {
                val kind = i.getValue("kind").toInt()
                val seed = TeamIdentity.decodeCode(i.getValue("code"), kind)
                if (v.expect != "ok") return
                assertEquals(o.getValue("seed"), hex(seed))
                assertEquals(o.getValue("canonical"), TeamIdentity.recoveryCode(seed, kind).replace("-", ""))
            }
            "shares" -> {
                val idHex = i.getValue("id")
                val seed = combineTwoShares(
                    parseOfflineShare(i.getValue("a"), idHex),
                    parseOfflineShare(i.getValue("b"), idHex),
                )
                if (v.expect != "ok") return
                assertEquals(o.getValue("seed"), hex(seed))
                assertEquals(idHex, hex(TeamSuite.deviceId(TeamIdentity.recovery(seed, 5).keys())))
            }
            "enroll" -> {
                val e = TeamIdentity.verifyEnrollment(signed())
                TeamIdentity.verifyInvite(e, e.invite!!, e.account, read("secret"))
                if (v.expect != "ok") return
                assertEquals(o.getValue("mac"), hex(e.mac!!))
                assertEquals(o.getValue("commitment"), hex(e.commitment))
            }
            "sas" -> {
                val enrollRaw = byName.getValue(i.getValue("enroll")).input.getValue("signed")
                val e = TeamIdentity.verifyEnrollment(TeamSuite.parseSigned(raw(enrollRaw)))
                TeamIdentity.verifyInvite(e, e.invite!!, e.account, read("secret"))
                val code = TeamIdentity.safetyCode(
                    enrollment = e,
                    reveal = read("reveal"),
                    approver = DeviceKeys(read("sign"), read("kem")),
                    locked = read("locked"),
                    challenge = read("challenge"),
                )
                TeamIdentity.confirmCode(code, i.getValue("groups").split(" "))
                if (v.expect == "ok") assertEquals(o.getValue("code"), code)
            }
            "invite" -> {
                val link = TeamIdentity.parseInvite(i.getValue("uri"), i.getValue("instance"), directed = true)
                if (v.expect != "ok") return
                assertEquals(o.getValue("token"), hex(link.token))
                assertEquals(if (o["parts"] == "1") 4 else 3, link.method)
            }
            "accept" -> {
                val s = signed()
                TeamCbor.decode(s.body)
                protocolCheck(
                    TeamSuite.verify(read("key"), TeamSuite.message("transfer-accept", s.body), s.signature),
                    ProtocolReason.INVALID_SIGNATURE,
                )
            }
            "chain" -> {
                val n = snapshot(v.name)
                if (v.expect != "ok") return
                assertEquals(o.getValue("seq").toLong(), n.head!!.seq)
                assertArrayEquals(raw(o.getValue("hash")), n.head!!.hash)
                assertEquals(o.getValue("epoch").toLong(), n.epoch)
                assertEquals(o.getValue("recovering"), n.recovering.toString())
                assertEquals(o.getValue("members").toInt(), n.members.size)
                assertEquals(
                    o.getValue("recipients"),
                    hex(TeamCbor.encode(CborArray(n.recipients.map { CborBytes(it) }))),
                )
            }
            "anchors" -> {
                val recRaw = byName.getValue(i.getValue("record")).input.getValue("signed")
                val commit = TeamCommitCodec.parseCommit(TeamSuite.parseSigned(raw(recRaw)).body)
                opt(i, "projectHead")?.let { phName ->
                    val st = snapshot(phName)
                    TeamChain.checkAnchors(commit.anchors, mapOf(hex(st.project!!) to st.head!!))
                }
                val expected = LinkedHashMap<String, ChainHead>()
                for (row in TeamCbor.list(TeamCbor.decode(read("expected")))) {
                    val items = TeamCbor.list(row, 3, 3)
                    expected[hex(TeamCbor.bytes(items[0]))] = TeamSuite.head(CborArray(listOf(items[1], items[2])))
                }
                TeamChain.checkAnchors(commit.anchors, expected)
            }
            "preview" -> {
                TeamLocal.confirmPreview(
                    preview = PreviewSummary(recovery = i.getValue("preview").toInt()),
                    actual = PreviewSummary(recovery = i.getValue("actual").toInt()),
                    confirmed = i["confirmed"] == "true",
                )
            }
            "version" -> {
                TeamLocal.checkVersion(
                    before = VersionSnapshot(i.getValue("before").toLong(), ChainHead(i.getValue("from").toLong(), ByteArray(32))),
                    after = VersionSnapshot(i.getValue("after").toLong(), ChainHead(i.getValue("to").toLong(), ByteArray(32))),
                )
            }
            "union" -> {
                val (project, team) = replayHistories(byName.getValue(i.getValue("source")).input)
                val selected = TeamLocal.effective(project, team).versions
                    .getValue("5-${hex(project[0].commit.project!!)}")
                val rows = LinkedHashMap<Long, List<CborValue>>()
                for ((idx, row) in TeamCbor.list(TeamCbor.decode(read("rows"))).withIndex()) {
                    rows[(idx + 1).toLong()] = TeamCbor.list(row)
                }
                opt(i, "missing")?.toLong()?.let { rows.remove(it) }
                val merged = TeamLocal.mergeWithdrawals(selected, rows)
                if (v.expect != "ok") return
                assertEquals(o.getValue("count").toInt(), merged.size)
                val targetRow = merged.firstOrNull { hex(TeamCbor.bytes(it[0])) == i.getValue("resource") }
                assertEquals(o.getValue("action").toLong(), targetRow?.let { TeamCbor.uint(it[4]) })
            }
            "effective" -> {
                var observedFailure: TeamCryptoException? = null
                for (projectFirst in listOf(true, false)) {
                    try {
                        val (project, team) = replayHistories(i, projectFirst)
                        val last = project.last()
                        val teamEnd = team.last()
                        val n = TeamLocal.effective(project, team)
                        if (v.expect != "ok") {
                            throw AssertionError("Expected ${v.expect} for ${v.name} (projectFirst=$projectFirst) but succeeded")
                        }
                        val output = LinkedHashMap<String, String>()
                        output["teamHash"] = hex(teamEnd.hash)
                        output["projectHash"] = hex(last.hash)
                        output["marked"] = n.marked.joinToString(",")
                        output["paused"] = n.pauseWrites.toString()
                        for ((key, latest) in n.latest) {
                            val type = key.substringBefore("-")
                            val selected = n.versions[key] ?: emptyList()
                            output["selected$type"] = selected.joinToString(",")
                            output["required$type"] = TeamLocal.requiredVersions(selected, latest).joinToString(",")
                        }
                        assertEquals(o, output)
                    } catch (e: TeamCryptoException) {
                        assertEquals(
                            v.expect,
                            e.reason.code,
                            "Vector ${v.name} (effective, projectFirst=$projectFirst) mismatch",
                        )
                        observedFailure = e
                    }
                }
                if (observedFailure != null) throw observedFailure
            }
            "receipt" -> {
                val recInput = byName.getValue(i.getValue("record")).input
                TeamChain.receive(
                    b = snapshot(recInput.getValue("prev")),
                    record = TeamSuite.parseSigned(raw(recInput.getValue("signed"))),
                    receipt = read("proof"),
                    publicKeys = listOf(read("key")),
                )
            }
            "collection" -> {
                val sizes = LinkedHashMap<String, ByteArray>()
                for ((k, sizeStr) in i) {
                    if (k != "prev") sizes[k] = ByteArray(sizeStr.toInt())
                }
                TeamChain.checkEnvelopes(snapshot(i.getValue("prev")), sizes)
            }
            "resume" -> {
                var state = snapshot(i.getValue("prev"))
                val doneName = i.getValue("done")
                for (stepName in listOf(i.getValue("first"), i.getValue("next"), doneName)) {
                    val row = byName.getValue(stepName).input
                    state = TeamChain.receive(
                        b = state,
                        record = TeamSuite.parseSigned(raw(row.getValue("signed"))),
                        receipt = raw(row.getValue("receipt")),
                        publicKeys = listOf(raw(row.getValue("server"))),
                        team = snapshot(row.getValue("team")),
                    )
                    assertEquals(snapshot(stepName), state)
                    assertEquals(stepName != doneName, state.recovering)
                }
                assertEquals(o.getValue("hash"), hex(state.head!!.hash))
            }
            "replay" -> {
                val source = byName.getValue(i.getValue("record")).input
                val s = TeamSuite.parseSigned(raw(source.getValue("signed")))
                val prev = opt(i, "prev")?.let(::snapshot)
                val stored = opt(i, "stored")?.let(::raw)
                val next = TeamChain.replay(
                    maintenance = i["maintenance"] == "true",
                    b = prev,
                    record = s,
                    receipt = read("receipt"),
                    publicKeys = listOf(raw(source.getValue("server"))),
                    storedHash = stored,
                )
                if (stored == null) {
                    assertEquals(snapshot(i.getValue("record")).head, next.head)
                }
            }
            "padding" -> {
                val size = i.getValue("size").toInt()
                val p = TeamObject.pad7816(ByteArray(size), 3)
                if (v.expect != "ok") return
                assertEquals(o.getValue("size").toInt(), p.size)
                assertEquals(size, TeamObject.unpad7816(p, 3).size)
            }
            "unpad" -> {
                TeamObject.unpad7816(read("data"), 3)
            }
            "payload" -> {
                val decoded = TeamObject.payload(i.getValue("type").toInt(), read("raw"))
                assertEquals(i.getValue("raw"), hex(TeamCbor.encode(decoded, allowText = true)))
            }
            "object" -> {
                val n = snapshot(i.getValue("publication"))
                val basePub = n.publications.values.first()
                val pub = when (i["case"]) {
                    "absent" -> null
                    "digest" -> basePub.copy(
                        digest = basePub.digest.copyOf().also { it[0] = ((it[0].toInt() + 1) and 0xFF).toByte() },
                    )
                    "older" -> basePub.copy(version = basePub.version + 1L)
                    else -> basePub
                }
                val s = signed()
                val h = TeamObject.verifyObject(
                    state = snapshot(i.getValue("prev")),
                    team = opt(i, "team")?.let(::snapshot),
                    record = s,
                    ciphertext = read("ct"),
                    publication = pub,
                )
                val dek = TeamObject.unwrapDek(read("key"), h.wrapNonce, h.wrapped, TeamObject.wrapAad(h.ctx))
                assertEquals(i.getValue("dek"), hex(dek))
                assertEquals(
                    i.getValue("ct"),
                    hex(TeamObject.encryptObject(dek, h.nonce, s.body, read("plain"), h.ctx.type)),
                )
                assertEquals(
                    i.getValue("plain"),
                    hex(TeamObject.decryptObject(dek, h.nonce, s.body, read("ct"), h.ctx.type)),
                )
            }
            "aad" -> {
                TeamObject.decryptObject(read("dek"), read("nonce"), read("header"), read("ct"), 1)
            }
            "rewrap" -> {
                val m = TeamCbor.map(TeamCbor.decode(read("original")), intArrayOf(0, 1, 2, 3, 4, 5, 6, 7))
                val h = TeamObject.verifyRewrap(
                    state = snapshot(i.getValue("prev")),
                    team = snapshot(i.getValue("team")),
                    record = signed(),
                    original = ObjectContext(
                        scope = Scope(
                            instance = TeamCbor.bytes(m[1]),
                            team = TeamCbor.bytes(m[2]),
                            project = TeamCbor.bytes(m[3]),
                        ),
                        type = TeamCbor.uint(m[4]).toInt(),
                        id = TeamCbor.bytes(m[5]),
                        version = TeamCbor.uint(m[6]),
                        epoch = TeamCbor.uint(m[7]),
                    ),
                )
                val dek = TeamObject.unwrapDek(read("key"), h.wrapNonce, h.wrapped, TeamObject.wrapAad(h.ctx))
                if (v.expect != "ok") return
                assertEquals(o.getValue("dek"), hex(dek))
            }
            "scan" -> {
                val scanned = TeamIdentity.parseScanCode(i.getValue("code"))
                assertEquals(i.getValue("code"), TeamIdentity.scanCode(scanned.body, scanned.secret))
                val answer = TeamIdentity.scanAnswer(scanned.enrollment, scanned.secret, DeviceKeys(read("sign"), read("kem")))
                assertEquals(o.getValue("answer"), hex(answer))
                protocolCheck(TeamSuite.equalConstantTime(answer, read("nonce")), ProtocolReason.INVALID_SIGNATURE)
            }
            else -> error("Unknown vector kind: ${v.kind}")
        }
    }

    @Test
    fun `vector file matches pinned SHA-256 and counts`() {
        assertEquals(EXPECTED_SHA256, hex(TeamSuite.sha256(sourceBytes)))
        assertEquals(455, vectors.size)
        assertEquals(vectors.size, byName.size)
        assertEquals(210, vectors.count { it.expect == "ok" })
        assertEquals(243, vectors.count { it.expect != "ok" && it.expect != "sync_required" })
        assertEquals(2, vectors.count { it.expect == "sync_required" })
    }

    @TestFactory
    fun `all 455 suite1 interop vectors match expected outcome and reason`(): List<DynamicTest> = checking(vectors)

    @Test
    fun `records are written the way they are read`() {
        val signed = setOf(2, 3, 6, 7, 8, 22, 23, 25, 27)
        val bodies = vectors.filter { it.kind == "chain" && it.expect == "ok" }
            .map { TeamSuite.parseSigned(raw(it.input.getValue("signed"))).body }
            .filter { body -> TeamCommitCodec.parseCommit(body).ops.all { it.code in signed } }
        assertEquals(signed, bodies.flatMap { TeamCommitCodec.parseCommit(it).ops }.map { it.code }.toSet())
        for (body in bodies) assertEquals(hex(body), hex(TeamCbor.encode(TeamCommitCodec.written(TeamCommitCodec.parseCommit(body)))))
    }

    @TestFactory
    fun `scan codes and the answers to them match the shared vectors`(): List<DynamicTest> {
        val source = resource(SCAN_RESOURCE)
        assertEquals(SCAN_SHA256, hex(TeamSuite.sha256(source)))
        return checking(Json.decodeFromString<List<Suite1Vector>>(source.toString(Charsets.UTF_8)))
    }

    private fun checking(vectors: List<Suite1Vector>): List<DynamicTest> = vectors.map { v ->
        DynamicTest.dynamicTest("${v.kind}:${v.name}") {
            var actual = "ok"
            try {
                runVector(v)
            } catch (e: TeamCryptoException) {
                actual = e.reason.code
            }
            assertEquals(v.expect, actual, "Vector ${v.name} (${v.kind}) mismatch")
        }
    }

    @Test
    fun `cbor rejects uint64 overflow above 2^53-1 and unpaired utf16 surrogates`() {
        // 0x1b followed by 0xffffffffffffffff (2^64 - 1) must be rejected without signed Long wraparound.
        val maxUint64 = byteArrayOf(
            0x1b,
            0xff.toByte(), 0xff.toByte(), 0xff.toByte(), 0xff.toByte(),
            0xff.toByte(), 0xff.toByte(), 0xff.toByte(), 0xff.toByte(),
        )
        val err1 = assertThrows(TeamCryptoException::class.java) { TeamCbor.decode(maxUint64) }
        assertEquals(ProtocolReason.INVALID_FORMAT, err1.reason)

        // 2^53 - 1 round-trips; 2^53 is rejected.
        val maxSafeEncoded = TeamCbor.encode(CborUint(MAX_SAFE_UINT))
        assertEquals(CborUint(MAX_SAFE_UINT), TeamCbor.decode(maxSafeEncoded))
        val err2 = assertThrows(TeamCryptoException::class.java) { TeamCbor.encode(CborUint(MAX_SAFE_UINT + 1L)) }
        assertEquals(ProtocolReason.INVALID_FORMAT, err2.reason)

        // Unpaired high surrogate must be rejected when encoding text.
        val err3 = assertThrows(TeamCryptoException::class.java) {
            TeamCbor.encode(CborText("\uD800"), allowText = true)
        }
        assertEquals(ProtocolReason.INVALID_FORMAT, err3.reason)
    }

    @Test
    fun `commit parser enforces 64 operations maximum`() {
        val id16 = ByteArray(16) { 0x11 }
        val hash32 = ByteArray(32) { 0x22 }
        val op = TeamCbor.fields(CborUint(2L), CborBytes(id16))

        fun commitWithOps(count: Int): ByteArray = TeamCbor.encode(
            TeamCbor.fields(
                CborUint(1L),
                CborUint(1L),
                CborBytes(id16),
                CborBytes(id16),
                null,
                CborUint(1L),
                CborBytes(hash32),
                CborBytes(id16),
                CborArray(List(count) { op }),
                null,
                null,
                CborUint(1700000000L),
            ),
        )

        val ok64 = TeamCommitCodec.parseCommit(commitWithOps(MAX_OPS_PER_COMMIT))
        assertEquals(MAX_OPS_PER_COMMIT, ok64.ops.size)

        val err65 = assertThrows(TeamCryptoException::class.java) {
            TeamCommitCodec.parseCommit(commitWithOps(MAX_OPS_PER_COMMIT + 1))
        }
        assertEquals(ProtocolReason.INVALID_FORMAT, err65.reason)
    }

    @Test
    fun `hpke seal and open are thread-safe across concurrent calls`() {
        val scope = Scope(
            instance = ByteArray(16) { 0x01 },
            team = ByteArray(16) { 0x02 },
            project = ByteArray(16) { 0x03 },
        )
        val devices = List(8) { TeamSuite.generateDevice() }
        val executor = Executors.newFixedThreadPool(4)
        try {
            val tasks = (0 until 32).map { idx ->
                Callable {
                    val dev = devices[idx % devices.size]
                    val key = ByteArray(32) { ((idx + it) and 0xFF).toByte() }
                    val epoch = (idx + 1).toLong()
                    val ctx = EnvelopeContext(
                        scope = scope,
                        epoch = epoch,
                        recipient = TeamSuite.deviceId(dev.keys()),
                        check = TeamSuite.keyCheck(scope, epoch, key),
                    )
                    val sealed = TeamEnvelope.sealEnvelope(ctx, dev.kem, key)
                    assertEquals(80, sealed.size)
                    val opened = TeamEnvelope.openEnvelope(ctx, dev.secret, sealed)
                    assertArrayEquals(key, opened)
                    true
                }
            }
            val results = executor.invokeAll(tasks)
            assertTrue(results.all { it.get() })
        } finally {
            executor.shutdownNow()
            devices.forEach { it.clearSecrets() }
        }
    }

    @Test
    fun `object encryption and recovery code buffers stay intact on success and reject failures`() {
        val dek = ByteArray(32) { (it + 1).toByte() }
        val nonce = ByteArray(12) { (it + 2).toByte() }
        val header = TeamCbor.encode(TeamCbor.fields(CborUint(1L)))
        val plain = TeamCbor.encode(TeamCbor.fields(CborText("project-name")), allowText = true)
        val plainCopy = plain.copyOf()

        val ct = TeamObject.encryptObject(dek, nonce, header, plain, 1)
        assertArrayEquals(plainCopy, plain)
        assertArrayEquals(plainCopy, TeamObject.decryptObject(dek, nonce, header, ct, 1))

        val badTag = ct.copyOf().also { it[it.lastIndex] = (it[it.lastIndex].toInt() xor 1).toByte() }
        val decErr = assertThrows(TeamCryptoException::class.java) {
            TeamObject.decryptObject(dek, nonce, header, badTag, 1)
        }
        assertEquals(ProtocolReason.INVALID_OBJECT, decErr.reason)

        val encErr = assertThrows(TeamCryptoException::class.java) {
            TeamObject.encryptObject(ByteArray(16), nonce, header, plain, 1)
        }
        assertEquals(ProtocolReason.INVALID_FORMAT, encErr.reason)

        val seed = ByteArray(32) { (0xA0 + it).toByte() }
        val seedCopy = seed.copyOf()
        val encoded = TeamIdentity.recoveryCode(seed, 3)
        assertArrayEquals(seedCopy, seed)
        assertArrayEquals(seedCopy, TeamIdentity.decodeCode(encoded.lowercase(), 3))

        val badCodeErr = assertThrows(TeamCryptoException::class.java) {
            TeamIdentity.decodeCode("YCRS28WSQ26JWP3194HV3HP45QS5R40V228M8VH0V7820KN457Z4AGFFS410KH921Q93", 3)
        }
        assertEquals(ProtocolReason.OFFLINE_ONLY, badCodeErr.reason)

        val rk = TeamIdentity.recovery(seed, 3)
        assertEquals(32, rk.sign.size)
        assertEquals(32, rk.kem.size)
        rk.clearSecrets()
        assertTrue(rk.signSeed.all { it == 0.toByte() })
        assertTrue(rk.secret.all { it == 0.toByte() })
    }

    @Test
    fun `commit parser rejects unknown and out-of-range operation codes`() {
        val id16 = ByteArray(16) { 0x11 }
        val hash32 = ByteArray(32) { 0x22 }

        fun singleOpTeamCommit(opCode: Long): ByteArray = TeamCbor.encode(
            TeamCbor.fields(
                CborUint(1L),
                CborUint(1L),
                CborBytes(id16),
                CborBytes(id16),
                null,
                CborUint(1L),
                CborBytes(hash32),
                CborBytes(id16),
                CborArray(listOf(TeamCbor.fields(CborUint(opCode), CborBytes(id16)))),
                null,
                null,
                CborUint(1700000000L),
            ),
        )

        fun singleOpProjectCommit(opCode: Long): ByteArray = TeamCbor.encode(
            TeamCbor.fields(
                CborUint(1L),
                CborUint(2L),
                CborBytes(id16),
                CborBytes(id16),
                CborBytes(id16),
                CborUint(1L),
                CborBytes(hash32),
                CborBytes(id16),
                CborArray(listOf(TeamCbor.fields(CborUint(opCode), CborBytes(id16)))),
                TeamSuite.headToCbor(ChainHead(0L, hash32)),
                null,
                CborUint(1700000000L),
            ),
        )

        val valid = TeamCommitCodec.parseCommit(singleOpTeamCommit(2L))
        assertEquals(1, valid.ops.size)
        assertTrue(valid.ops[0] is TeamOperation.MemberAdd)

        val invalidCodes = listOf(
            0L,
            10L,
            20L,
            26L,
            29L,
            (1L shl 32) + 2L,
            (1L shl 32) + 21L,
            (2L shl 32) + 2L,
            MAX_SAFE_UINT,
        )
        for (badCode in invalidCodes) {
            val err = assertThrows(TeamCryptoException::class.java, {
                TeamCommitCodec.parseCommit(singleOpTeamCommit(badCode))
            }, "Expected invalid_format for team opCode=$badCode")
            assertEquals(ProtocolReason.INVALID_FORMAT, err.reason, "Unexpected reason for team opCode=$badCode")
        }

        val projErr = assertThrows(TeamCryptoException::class.java) {
            TeamCommitCodec.parseCommit(singleOpProjectCommit((1L shl 32) + 21L))
        }
        assertEquals(ProtocolReason.INVALID_FORMAT, projErr.reason)
    }

    @Test
    fun `sensitive wrapper types redact secrets in toString`() {
        val dev = TeamSuite.generateDevice()
        try {
            val devText = dev.toString()
            assertTrue(!devText.contains(dev.seed.contentToString()))
            assertTrue(!devText.contains(dev.secret.contentToString()))
            assertTrue(!devText.contains(hex(dev.seed)))
            assertTrue(!devText.contains(hex(dev.secret)))
        } finally {
            dev.clearSecrets()
        }

        val seed = ByteArray(32) { (0x50 + it).toByte() }
        val rk = TeamIdentity.recovery(seed, 3)
        try {
            val rkText = rk.toString()
            assertTrue(!rkText.contains(rk.signSeed.contentToString()))
            assertTrue(!rkText.contains(rk.secret.contentToString()))
            assertTrue(!rkText.contains(hex(rk.signSeed)))
            assertTrue(!rkText.contains(hex(rk.secret)))
        } finally {
            rk.clearSecrets()
        }

        val token = ByteArray(32) { (0x70 + it).toByte() }
        val secret = ByteArray(16) { (0x90 + it).toByte() }
        val invite = ParsedInvite(token = token, method = 3, secret = secret, anchor = ChainHead(1L, ByteArray(32)))
        val inviteText = invite.toString()
        assertTrue(!inviteText.contains(token.contentToString()))
        assertTrue(!inviteText.contains(secret.contentToString()))
        assertTrue(!inviteText.contains(hex(token)))
        assertTrue(!inviteText.contains(hex(secret)))
    }
}
