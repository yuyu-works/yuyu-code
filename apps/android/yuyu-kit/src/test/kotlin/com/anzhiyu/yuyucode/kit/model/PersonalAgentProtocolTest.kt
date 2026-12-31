package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.artifactFile
import com.anzhiyu.yuyucode.kit.client.artifactVersions
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.botWorkspaceRead
import com.anzhiyu.yuyucode.kit.client.bots
import com.anzhiyu.yuyucode.kit.client.exportArtifact
import com.anzhiyu.yuyucode.kit.client.readArtifact
import com.anzhiyu.yuyucode.kit.client.reassignBotWork
import com.anzhiyu.yuyucode.kit.client.retryPendingBotRequest
import com.anzhiyu.yuyucode.kit.client.setPersonalBot
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.PushContent
import com.anzhiyu.yuyucode.kit.push.PushCrypto
import com.anzhiyu.yuyucode.kit.push.PushNotice
import com.anzhiyu.yuyucode.kit.push.PushOpener
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.Relay
import java.util.Base64

class PersonalAgentProtocolTest {

    private fun parseObj(raw: String): JsonObject =
        YuyuJson.parseToJsonElement(raw) as JsonObject

    @Test
    fun `decodes BotList personal agent metadata and degrades cleanly on legacy hosts`() = runTest {
        val modernChannel = FixtureChannel(features = setOf(PERSONAL_AGENT_V1_FEATURE))
        modernChannel.respondJson(
            "bots.list",
            """
            {
              "bots": [
                {
                  "id": "bot-assist1",
                  "name": "My Assistant",
                  "handle": "me",
                  "routing": {
                    "acceptAutoRoute": true,
                    "specialties": ["quotes", "reports"],
                    "examples": ["Make a monthly quote"],
                    "defaultTarget": { "hostId": null, "projectPath": "/work/quotes" }
                  }
                }
              ],
              "requests": [],
              "channels": [],
              "personalBotId": "bot-assist1",
              "routingMode": "confirm"
            }
            """.trimIndent(),
        )
        val modernList = HostClient(modernChannel).bots()
        assertEquals("bot-assist1", modernList.personalBotId)
        assertEquals(BotRoutingMode.CONFIRM, modernList.routingMode)
        val routing = requireNotNull(modernList.bots.first().routing)
        assertTrue(routing.acceptAutoRoute)
        assertEquals(listOf("quotes", "reports"), routing.specialties)
        assertEquals(listOf("Make a monthly quote"), routing.examples)
        assertNull(routing.defaultTarget?.hostId)
        assertEquals("/work/quotes", routing.defaultTarget?.projectPath)

        val legacyChannel = FixtureChannel(features = emptySet())
        legacyChannel.respondJson(
            "bots.list",
            """
            {
              "bots": [{ "id": "bot-old123", "name": "Legacy Bot" }],
              "requests": [],
              "channels": []
            }
            """.trimIndent(),
        )
        val legacyList = HostClient(legacyChannel).bots()
        assertNull(legacyList.personalBotId)
        assertNull(legacyList.routingMode)
        assertNull(legacyList.bots.first().routing)
        assertFalse(legacyChannel.hasFeature(PERSONAL_AGENT_V1_FEATURE))
    }

    @Test
    fun `serializes bots setPersonal and bots reassign matching PR 600 contract`() = runTest {
        assertThrows(IllegalArgumentException::class.java) {
            BotReassignParams(
                requestId = "req-1",
                handoffId = "ho-1",
                target = BotReassignTarget.Bot("bot-target1"),
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            BotReassignParams(
                target = BotReassignTarget.Bot("bot-target1"),
            )
        }

        val channel = FixtureChannel(features = setOf(PERSONAL_AGENT_V1_FEATURE))
        channel.respondJson(
            "bots.setPersonal",
            """{ "personalBotId": "bot-assist1", "routingMode": "auto" }""",
        )
        channel.respondJson(
            "bots.reassign",
            """
            {
              "previousRequestId": "req-old",
              "handoff": {
                "id": "ho-new",
                "fromBotId": "bot-assist1",
                "toBotId": "bot-oncall1",
                "title": "Fix export 500",
                "status": "running",
                "reassignedFrom": {
                  "kind": "self",
                  "botId": "bot-assist1",
                  "botName": "My Assistant",
                  "requestId": "req-old",
                  "at": 1766300000000
                }
              },
              "rememberedMemoryId": "mem-42"
            }
            """.trimIndent(),
        )
        val client = HostClient(channel)

        val personal = client.setPersonalBot("bot-assist1", BotRoutingMode.AUTO)
        assertEquals("bot-assist1", personal.personalBotId)
        assertEquals(BotRoutingMode.AUTO, personal.routingMode)
        val setReq = channel.recorded[0]
        assertEquals("bots.setPersonal", setReq.method)
        assertEquals("bot-assist1", setReq.params.str("botId"))
        assertEquals("auto", setReq.params.str("routingMode"))

        val clearedChannel = FixtureChannel(features = setOf(PERSONAL_AGENT_V1_FEATURE))
        clearedChannel.respondJson(
            "bots.setPersonal",
            """{ "personalBotId": null, "routingMode": "auto" }""",
        )
        HostClient(clearedChannel).setPersonalBot(null)
        assertEquals(JsonNull, clearedChannel.lastRequest!!.params["botId"])
        assertFalse("routingMode" in clearedChannel.lastRequest!!.params)

        val reassignResult = client.reassignBotWork(
            BotReassignParams(
                requestId = "req-old",
                target = BotReassignTarget.Bot("bot-oncall1"),
                rememberRule = true,
                ruleNote = "Route shop-admin errors to On-Call",
            ),
        )
        assertEquals("req-old", reassignResult.previousRequestId)
        assertEquals("ho-new", reassignResult.handoff?.id)
        assertEquals("bot-assist1", reassignResult.handoff?.reassignedFrom?.botId)
        assertTrue(reassignResult.handoff?.reassignedFrom?.isSelf == true)
        assertEquals("mem-42", reassignResult.rememberedMemoryId)

        val reassignReq = channel.recorded[1]
        assertEquals("bots.reassign", reassignReq.method)
        assertEquals("req-old", reassignReq.params.str("requestId"))
        assertFalse("handoffId" in reassignReq.params)
        assertEquals("bot", reassignReq.params.obj("target")?.str("kind"))
        assertEquals("bot-oncall1", reassignReq.params.obj("target")?.str("botId"))
        assertEquals(true, reassignReq.params.bool("rememberRule"))
        assertEquals("Route shop-admin errors to On-Call", reassignReq.params.str("ruleNote"))

        val selfTargetJson = BotReassignParams(
            handoffId = "ho-1",
            target = BotReassignTarget.Self(
                hostId = null,
                projectPath = "/repo",
                includeHostId = true,
            ),
            prompt = "Re-run with Q2 pricing",
            rememberRule = false,
            ruleNote = "   ",
        ).toJsonObject()
        assertEquals("ho-1", selfTargetJson.str("handoffId"))
        assertFalse("requestId" in selfTargetJson)
        assertEquals("Re-run with Q2 pricing", selfTargetJson.str("prompt"))
        assertFalse("ruleNote" in selfTargetJson)
        assertEquals("self", selfTargetJson.obj("target")?.str("kind"))
        assertEquals(JsonNull, selfTargetJson.obj("target")?.get("hostId"))
        assertEquals("/repo", selfTargetJson.obj("target")?.str("projectPath"))

        // Decodes explicit workspace:false clearing prior workspace:true and originalPromptUnavailable.
        val handoffCleared = ThreadEntry.fromJson(
            parseObj(
                """
                {
                  "kind": "bot_handoff",
                  "id": "e-ho-1",
                  "handoffId": "ho-1",
                  "botId": "bot-quote1",
                  "botName": "Quotes",
                  "botHandle": "quotes",
                  "prompt": "Make Q2 quote",
                  "status": "sent",
                  "targetHostId": "host-office",
                  "targetHostName": "Office Mac",
                  "projectPath": "/work/quotes",
                  "projectName": "quotes",
                  "workspace": false,
                  "routingReason": "Quotes owns pricing sheets",
                  "reassignedTo": { "kind": "bot", "botId": "bot-dev", "botName": "Dev", "handoffId": "ho-2", "at": 1766300001000 }
                }
                """.trimIndent(),
            ),
        ) as ThreadEntry.BotHandoff
        assertEquals("ho-1", handoffCleared.entry.handoffId)
        assertEquals(false, handoffCleared.entry.workspace)
        assertEquals("Office Mac", handoffCleared.entry.targetHostName)
        assertEquals("/work/quotes", handoffCleared.entry.projectPath)
        assertEquals("bot-dev", handoffCleared.entry.reassignedTo?.botId)

        val unavailableResult = ModelJson.decodeFromString<BotReassignResult>(
            """{"previousHandoffId":"ho-old","originalPromptUnavailable":true,"rememberedMemoryId":null}""",
        )
        assertEquals(true, unavailableResult.originalPromptUnavailable)
    }

    @Test
    fun `decodes deliverables tolerantly and supports artifact-only bot_delivery entries`() {
        val rawDelivery = parseObj(
            """
            {
              "kind": "bot_delivery",
              "id": "entry-del-1",
              "botId": "bot-assist1",
              "requestId": "req-quote-1",
              "title": "January Quote",
              "fromBotId": "bot-quote1",
              "fromBotName": "Quotes",
              "workedMs": 360000,
              "replyTo": "Manager Wang",
              "replyDraft": "Here is the January quote for 200 units.",
              "deliverables": [
                {
                  "kind": "artifact",
                  "artifactId": "art-1",
                  "version": 2,
                  "title": "January Quote.xlsx",
                  "artifactType": "sheet",
                  "hostId": "host-office",
                  "projectPath": "/work/quotes"
                },
                {
                  "kind": "file",
                  "name": "January Quote.pdf",
                  "relativePath": "notes/deliveries/req-quote-1/quote.pdf",
                  "bytes": 114688,
                  "mimeType": "application/pdf",
                  "hostId": null
                },
                {
                  "kind": "code_change",
                  "requestId": "req-quote-1"
                },
                {
                  "kind": "future_unknown_kind",
                  "foo": "bar"
                }
              ]
            }
            """.trimIndent(),
        )
        val parsed = ThreadEntry.fromJson(rawDelivery) as ThreadEntry.BotDelivery
        val entry = parsed.entry
        assertEquals("bot-quote1", entry.fromBotId)
        assertEquals("Quotes", entry.fromBotName)
        assertEquals(360000.0, entry.workedMs)
        assertEquals("Manager Wang", entry.replyTo)
        assertEquals("Here is the January quote for 200 units.", entry.replyDraft)

        val deliverables = requireNotNull(entry.deliverables)
        assertEquals(3, deliverables.size)
        val art = deliverables[0] as BotDeliverable.Artifact
        assertEquals("art-1", art.artifactId)
        assertEquals(2, art.version)
        assertEquals("sheet", art.artifactType)
        assertEquals("host-office", art.hostId)

        val file = deliverables[1] as BotDeliverable.File
        assertEquals("January Quote.pdf", file.name)
        assertEquals("notes/deliveries/req-quote-1/quote.pdf", file.relativePath)
        assertEquals(114688L, file.bytes)
        assertEquals("application/pdf", file.mimeType)
        assertNull(file.hostId)

        val code = deliverables[2] as BotDeliverable.CodeChange
        assertEquals("req-quote-1", code.requestId)
        // Mixed delivery with a CodeChange deliverable still surfaces pending code-delivery choice.
        assertFalse(entry.isArtifactOnlyDelivery())
        assertTrue(parsed.toPendingRequest() is ThreadRequest.BotDelivery)

        // Artifact/file-only delivery with summary must NOT surface a git code-delivery RequestDock.
        val artifactOnly = ThreadEntry.fromJson(
            parseObj(
                """
                {
                  "kind": "bot_delivery",
                  "id": "entry-del-art-only",
                  "botId": "bot-assist1",
                  "requestId": "req-quote-2",
                  "title": "Q2 Quote",
                  "delivery": { "summary": "Prepared the 50-seat quote." },
                  "deliverables": [
                    { "kind": "artifact", "artifactId": "art-2", "version": 1, "title": "Q2 Quote", "artifactType": "document" }
                  ]
                }
                """.trimIndent(),
            ),
        ) as ThreadEntry.BotDelivery
        assertTrue(artifactOnly.entry.isArtifactOnlyDelivery())
        assertNull(artifactOnly.toPendingRequest())

        // Failed Personal Agent delivery also must NOT surface a git code-delivery RequestDock.
        val failedDelivery = ThreadEntry.fromJson(
            parseObj(
                """
                {
                  "kind": "bot_delivery",
                  "id": "entry-del-failed",
                  "botId": "bot-assist1",
                  "requestId": "req-quote-3",
                  "title": "Q2 Quote",
                  "failed": true,
                  "error": "Source workbook was locked."
                }
                """.trimIndent(),
            ),
        ) as ThreadEntry.BotDelivery
        assertTrue(failedDelivery.entry.isArtifactOnlyDelivery())
        assertNull(failedDelivery.toPendingRequest())
    }

    @Test
    fun `decodes which Bot asks and the words a result sets apart`() {
        val asks = ThreadEntry.fromJson(
            parseObj(
                """
                {
                  "kind": "bot_work_request",
                  "id": "entry-ask-1",
                  "workSessionId": "work-1",
                  "workSessionTitle": "January Quote",
                  "toolTitle": "Which price list?",
                  "askedBy": { "botId": "bot-quote1", "botName": "Quotes" },
                  "permission": {
                    "requestId": "perm-1",
                    "options": [{ "id": "allow", "name": "Allow", "kind": "allow_once" }]
                  }
                }
                """.trimIndent(),
            ),
        ) as ThreadEntry.BotWorkRequest
        assertEquals(AskingBot(botId = "bot-quote1", botName = "Quotes"), asks.entry.askedBy)
        assertTrue(asks.toPendingRequest() is ThreadRequest.BotWorkRequest)

        val back = ThreadEntry.fromJson(
            parseObj(
                """
                {
                  "kind": "user",
                  "id": "entry-back-1",
                  "content": [],
                  "from": {
                    "sessionId": "work-1",
                    "handoff": {
                      "id": "job-1",
                      "botId": "bot-quote1",
                      "name": "Quotes",
                      "title": "January Quote",
                      "status": "completed",
                      "result": "Done.\n\nReply to Mr. Wang:\n> Here it is.",
                      "replySuggestion": { "label": "Reply to Mr. Wang", "text": "Here it is.", "rest": "Done." },
                      "tookMs": 1000
                    }
                  }
                }
                """.trimIndent(),
            ),
        ) as ThreadEntry.User
        assertEquals(
            HandoffReply(label = "Reply to Mr. Wang", text = "Here it is.", rest = "Done."),
            back.entry.from?.handoff?.replySuggestion,
        )
    }

    @Test
    fun `updates HostCache on bot personalChanged and clears personalBotId when bot is removed`() {
        val cache = HostCache()
        cache.loadBots(
            BotList(
                bots = listOf(
                    BotView(id = "bot-assist1", name = "Assistant"),
                    BotView(id = "bot-quote1", name = "Quotes"),
                ),
                personalBotId = "bot-assist1",
                routingMode = BotRoutingMode.AUTO,
            ),
        )
        assertEquals("bot-assist1", cache.personalBotId)
        assertEquals(BotRoutingMode.AUTO, cache.botRoutingMode)

        val ev = HostEventMessage.fromJson(
            parseObj("""{"type":"bot.personalChanged","personalBotId":"bot-quote1","routingMode":"confirm"}"""),
        )
        assertTrue(ev is HostEventMessage.BotPersonalChanged)
        cache.apply(ev)
        assertEquals("bot-quote1", cache.personalBotId)
        assertEquals(BotRoutingMode.CONFIRM, cache.botRoutingMode)

        cache.apply(HostEventMessage.BotRemoved("bot-quote1"))
        assertNull(cache.personalBotId)
    }

    @Test
    fun `decodes delivery completion push payload and HostAttention with legacy fallback`() {
        val hostSeed = CryptoPrimitives.randomBytes(32)
        val hostPublicKey = CryptoPrimitives.ed25519PublicKey(hostSeed)
        val hostId = Relay.hostId(hostPublicKey)
        val device = NoiseKeyPair.generate()
        val opener = PushOpener(device, mapOf(hostId to hostPublicKey))

        val payload = jsonObj(
            "v" to 1,
            "host" to hostId,
            "hostName" to "Studio",
            "at" to 1766300000000L,
            "tag" to "bot-del-1",
            "title" to "Quotes delivered",
            "body" to "January Quote is ready",
            "kind" to "turn-ended",
            "sessionId" to "sess-bot-main",
            "botId" to "bot-assist1",
            "botName" to "Quotes",
            "requestId" to "req-quote-1",
            "deliverableCount" to 2,
            "primaryDeliverable" to jsonObj(
                "kind" to "artifact",
                "title" to "January Quote.xlsx",
                "artifactId" to "art-1",
                "hostId" to "host-office",
            ),
        )
        val sealed = Base64Url.encode(
            PushCrypto.seal(
                YuyuJson.encodeToString(JsonObject.serializer(), payload).toByteArray(Charsets.UTF_8),
                device.publicKey,
                hostSeed,
            ),
        )
        val content = requireNotNull(opener.open(sealed))
        val kind = content.kind as PushContent.Kind.TurnEnded
        assertEquals("sess-bot-main", kind.sessionId)
        assertEquals("bot-assist1", kind.botId)
        assertEquals("Quotes", kind.botName)
        assertEquals("req-quote-1", kind.requestId)
        assertEquals(2, kind.deliverableCount)
        assertEquals("art-1", kind.primaryDeliverable?.artifactId)
        assertEquals("host-office", kind.primaryDeliverable?.hostId)

        val notice = requireNotNull(PushPresentation.from(content)).notice
        assertEquals("bot-assist1", notice.botId)
        assertEquals("req-quote-1", notice.requestId)
        assertEquals(2, notice.deliverableCount)
        assertEquals("art-1", notice.primaryDeliverable?.artifactId)
        assertEquals(notice, PushNotice.fromUserInfo(notice.toUserInfo()))

        val attention = requireNotNull(
            HostAttention.fromEvent(
                parseObj(
                    """
                    {
                      "type": "attention",
                      "attention": {
                        "kind": "turn-ended",
                        "sessionId": "sess-bot-main",
                        "title": "Quotes delivered",
                        "body": "January Quote is ready",
                        "botId": "bot-assist1",
                        "botName": "Quotes",
                        "requestId": "req-quote-1",
                        "deliverableCount": 2,
                        "primaryDeliverable": {
                          "kind": "artifact",
                          "title": "January Quote.xlsx",
                          "artifactId": "art-1"
                        }
                      }
                    }
                    """.trimIndent(),
                ),
            ),
        )
        assertEquals("bot-assist1", attention.botId)
        assertEquals("Quotes", attention.botName)
        assertEquals("req-quote-1", attention.requestId)
        assertEquals(2, attention.deliverableCount)
        assertEquals("art-1", attention.primaryDeliverable?.artifactId)

        val legacyAttention = requireNotNull(
            HostAttention.fromEvent(
                parseObj(
                    """{"type":"attention","attention":{"kind":"turn-ended","sessionId":"s1","title":"Done","body":"Finished"}}""",
                ),
            ),
        )
        assertNull(legacyAttention.botId)
        assertNull(legacyAttention.requestId)
        assertNull(legacyAttention.deliverableCount)
        assertNull(legacyAttention.primaryDeliverable)
    }

    @Test
    fun `forwards optional hostId and sessionId on artifact proxy RPCs and omits them on legacy calls`() = runTest {
        val channel = FixtureChannel(features = setOf(PERSONAL_AGENT_V1_FEATURE))
        channel.respondJson(
            "artifacts.read",
            """{"id":"art-1","title":"Quote","version":1,"html":"<p>ok</p>","files":[]}""",
        )
        channel.respondJson(
            "artifacts.file",
            """{"bytes":"${Base64.getEncoder().encodeToString("abc".toByteArray())}"}""",
        )
        channel.respondJson(
            "artifacts.versions",
            """[{"version":1,"at":1766300000000,"note":"Initial"}]""",
        )
        channel.respondJson(
            "artifacts.export",
            """{"title":"Quote","files":[{"path":"Quote.xlsx","bytes":"${Base64.getEncoder().encodeToString("xlsx".toByteArray())}"}]}""",
        )
        val client = HostClient(channel)

        // Legacy call omits both hostId and sessionId completely.
        client.readArtifact("art-1", version = 1)
        assertFalse("hostId" in channel.lastRequest!!.params)
        assertFalse("sessionId" in channel.lastRequest!!.params)

        // Local deliverable proxy sends explicit hostId=null plus parent sessionId.
        client.readArtifact("art-1", version = 1, hostId = null, sessionId = "sess-main", includeNullHostId = true)
        assertEquals(JsonNull, channel.lastRequest!!.params["hostId"])
        assertEquals("sess-main", channel.lastRequest!!.params.str("sessionId"))

        // Remote deliverable proxy sends remote hostId plus parent sessionId across read/file/versions/export.
        client.readArtifact("art-1", version = 1, hostId = "host-office", sessionId = "sess-main")
        assertEquals("host-office", channel.lastRequest!!.params.str("hostId"))
        assertEquals("sess-main", channel.lastRequest!!.params.str("sessionId"))

        client.artifactFile("art-1", version = 1, path = "index.html", hostId = "host-office", sessionId = "sess-main")
        assertEquals("host-office", channel.lastRequest!!.params.str("hostId"))
        assertEquals("sess-main", channel.lastRequest!!.params.str("sessionId"))

        client.artifactVersions("art-1", hostId = "host-office", sessionId = "sess-main")
        assertEquals("host-office", channel.lastRequest!!.params.str("hostId"))
        assertEquals("sess-main", channel.lastRequest!!.params.str("sessionId"))

        client.exportArtifact("art-1", version = 1, format = "xlsx", hostId = "host-office", sessionId = "sess-main")
        assertEquals("host-office", channel.lastRequest!!.params.str("hostId"))
        assertEquals("sess-main", channel.lastRequest!!.params.str("sessionId"))

        // Private Bots default to auto-route off unless explicitly enabled.
        val privateDefault = BotView(id = "b-priv", name = "Private", collab = BotCollab(isPrivate = true))
        assertFalse(privateDefault.effectiveAcceptAutoRoute)
        val regularDefault = BotView(id = "b-reg", name = "Regular")
        assertTrue(regularDefault.effectiveAcceptAutoRoute)
    }

    @Test
    fun `demo personal agent fixtures decode real handoff, return, and self-done receipt entries in EN and ZH`() = runTest {
        for (zh in listOf(false, true)) {
            val channel = FixtureChannel.demo(includeInboxSamples = true, chinese = zh)
            val client = HostClient(channel)
            val list = client.bots()
            assertEquals("bot-personal-assistant", list.personalBotId)
            assertTrue(list.requests.any { it.source?.handoffId == "ho-demo-needs-you" && it.status == BotRequestStatus.WaitingUser })
            assertTrue(list.requests.any { it.source?.handoffId == "ho-demo-quote" && it.status == BotRequestStatus.Delivered })
            assertTrue(list.requests.any { it.source?.handoffId == "ho-demo-failed" && it.status == BotRequestStatus.Failed })

            val snap = client.snapshot("sess-demo-personal-agent")
            val state = ThreadState.fromSnapshot(snap)
            val handoffs = state.entries.filterIsInstance<ThreadEntry.BotHandoff>()
            val returnCards = state.entries.filterIsInstance<ThreadEntry.User>().filter { it.entry.from?.handoff != null }
            val receipts = state.entries.filterIsInstance<ThreadEntry.BotReceipt>()
            val legacyDeliveries = state.entries.filterIsInstance<ThreadEntry.BotDelivery>()

            assertEquals(3, handoffs.size)
            // A job that ended comes back whether it was done or not.
            assertEquals(
                listOf("ho-demo-failed" to "failed", "ho-demo-quote" to "completed"),
                returnCards.map { card -> card.entry.from?.handoff.let { it?.id to it?.status } },
            )
            assertEquals(1, receipts.size)
            assertNull(receipts.single().entry.jobs.single().targetBotId)
            assertTrue(legacyDeliveries.isEmpty())
            assertTrue(list.requests.all { it.replyDraft == null && it.replyTo == null })
        }
    }

    @Test
    fun `both sets of demo artifacts resolve by id and path without fallback to the dashboard`() = runTest {
        for (zh in listOf(false, true)) {
            val client = HostClient(FixtureChannel.demo(includeInboxSamples = true, chinese = zh))
            val listed = client.artifacts().associateBy { it.id }
            val expected = mapOf(
                "art-demo-quote" to ("document.md" to if (zh) "续费报价单" else "Renewal Quote"),
                "art-demo-pricing" to ("index.html" to if (zh) "团队年付" else "Team Annual"),
                "art-demo-4" to ("diagram.json" to "nodes"),
                "art-demo-2" to ("document.md" to "Noise_IKpsk1"),
            )
            for ((id, spec) in expected) {
                val (path, fragment) = spec
                val summary = listed.getValue(id)
                val content = client.readArtifact(id)
                assertEquals(summary.title, content.title)
                assertEquals(summary.version, content.version)
                assertEquals(summary.version, client.artifactVersions(id).maxOf { it.version })
                assertEquals(path, content.files.single().path)
                if (path == "index.html") assertTrue(content.html.isNotBlank(), id)
                else assertEquals("", content.html, id)
                val bytes = client.artifactFile(id, content.version, path)
                assertEquals(bytes.size, content.files.single().size)
                assertTrue(bytes.decodeToString().contains(fragment), id)
            }
            suspend fun missing(block: suspend () -> Unit) {
                val failure = runCatching { block() }.exceptionOrNull()
                assertEquals("not_found", (failure as? HostRpcException)?.code)
            }
            missing { client.readArtifact("missing") }
            missing { client.artifactVersions("missing") }
            missing { client.artifactFile("missing", 1, "index.html") }
            missing { client.artifactFile("art-demo-4", 2, "index.html") }
        }
    }

    @Test
    fun `demo deliverables open, under the titles the artifact list gives them`() = runTest {
        for (zh in listOf(false, true)) {
            val client = HostClient(FixtureChannel.demo(includeInboxSamples = true, chinese = zh))
            val listed = client.artifacts().associateBy { it.id }
            val delivered = client.bots().requests.flatMap { it.deliverables.orEmpty() }
            val artifacts = delivered.filterIsInstance<BotDeliverable.Artifact>()
            assertEquals(2, artifacts.size)
            for (artifact in artifacts) {
                assertEquals(artifact.title, listed[artifact.artifactId]?.title)
                val content = client.readArtifact(artifact.artifactId, artifact.version)
                assertEquals(artifact.title, content.title)
                val file = content.files.single()
                assertEquals(file.size, client.artifactFile(artifact.artifactId, artifact.version, file.path).size)
                assertEquals(artifact.version, client.artifactVersions(artifact.artifactId).maxOf { it.version })
            }
            val csv = delivered.filterIsInstance<BotDeliverable.File>().single()
            assertEquals(csv.bytes, client.botWorkspaceRead("bot-release-pilot", csv.relativePath).content.toByteArray().size.toLong())
        }
    }

    @Test
    fun `an expired job says which reason ended it`() {
        val expired = YuyuJson.decodeFromString(
            BotRequest.serializer(),
            """
            {
              "id": "req-1",
              "botId": "b-finance",
              "status": "expired",
              "targetHostName": "Office Mac mini",
              "error": "Office Mac mini did not come back online within 24 hours.",
              "errorCode": "bot_offline",
              "errorParams": { "host": "Office Mac mini", "hours": 24 }
            }
            """.trimIndent(),
        )
        assertEquals(BotRequestStatus.Expired, expired.status)
        assertEquals("bot_offline", expired.errorCode)
    }

    @Test
    fun `only interrupted routines offer a fresh run`() {
        val run = YuyuJson.decodeFromString(
            BotRequest.serializer(),
            """{"id":"run","botId":"notes","status":"failed","errorCode":"bot_routine_interrupted",
               "source":{"kind":"routine","routineId":"daily"}}""",
        )
        assertEquals(BotNotDoneCategory.INTERRUPTED, run.notDoneCategory)
        assertEquals("daily", run.interruptedRoutineId)
        val failed = run.copy(errorCode = null)
        assertEquals(BotNotDoneCategory.FAILED, failed.notDoneCategory)
        assertNull(failed.interruptedRoutineId)
    }

    @Test
    fun `work a restart interrupted is told from work that asks something`() {
        fun job(fields: String) = YuyuJson.decodeFromString(
            BotRequest.serializer(),
            """{ "id": "req-1", "botId": "b-finance", $fields }""",
        )
        val interrupted = job(""""status": "waiting_user", "interruptions": 1, "escalatedEntryId": null, "waitingTitle": null""")
        assertTrue(interrupted.isInterruptedWaiting)
        assertTrue(interrupted.isCutOff)
        // Any trace of a card means there is something to answer.
        for (card in listOf(
            """"escalatedEntryId": "entry-1"""",
            """"waitingTitle": "Run pnpm test"""",
            """"waitingUserSince": 1800000000000""",
            """"askedAt": 1800000000000""",
        )) {
            val asking = job(""""status": "waiting_user", $card""")
            assertFalse(asking.isInterruptedWaiting, card)
            assertFalse(asking.isCutOff, card)
        }
        assertFalse(job(""""status": "running"""").isCutOff)
        // A question that timed out can still be answered while its card is there, and only resumed once it is gone.
        assertFalse(job(""""status": "approval_timeout", "escalatedEntryId": "entry-1"""").isCutOff)
        val lostCard = job(""""status": "approval_timeout", "askedAt": 1800000000000""")
        assertTrue(lostCard.isCutOff)
        assertFalse(lostCard.isInterruptedWaiting)
    }

    @Test
    fun `resuming interrupted work asks the computer to carry it on`() = runTest {
        val channel = FixtureChannel()
        channel.respondJson("bots.retryPending", """{ "id": "req-1", "botId": "b-finance", "status": "running" }""")
        val resumed = HostClient(channel).retryPendingBotRequest("req-1")
        assertEquals(BotRequestStatus.Running, resumed.status)
        assertFalse(resumed.isCutOff)
    }
}
