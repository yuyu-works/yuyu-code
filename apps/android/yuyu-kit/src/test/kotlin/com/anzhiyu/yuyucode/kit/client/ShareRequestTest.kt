package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.client.ShareSession.Availability
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharingStatus
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class ShareRequestTest {
    private fun json(raw: String) = YuyuJson.parseToJsonElement(raw).jsonObject
    private fun status(
        page: String? = null, account: String? = "one", cloud: String = "cf", unanswered: String = "",
        extra: String = "", unavailable: Boolean = false,
    ): JsonObject {
        val publisher = account?.let { """{"email":"$it@example.invalid"}""" } ?: "null"
        val published = page?.let {
            """{"id":"art","version":11,"url":"https://example.invalid","publishedAt":0,"access":"$it","code":"7k4m"$extra}"""
        } ?: ""
        return json("""{"kettu":{"account":$publisher,"offered":true,"unreached":$unavailable},
            "cloudflare":{"accountId":"$cloud","subdomain":"demo"},"published":[$published],"unanswered":[$unanswered]}""")
    }

    private inner class Computer {
        var input = ShareSession.Input(11, 11, true, 1, true, false)
        val channel = FixtureChannel().respondJson("host.info", """{"sharing":true}""")
            .respondJson("sharing.publish", """{"failed":"storage_full"}""")
        val session = ShareSession("art", HostClient(channel, cloudSharing = true))
        val view get() = session.snapshot(input)
        val methods get() = channel.recorded.map { it.method }
        fun event(value: JsonObject) = session.receive(YuyuJson.decodeFromJsonElement(SharingStatus.serializer(), value))
        suspend fun open(value: JsonObject = status()) {
            channel.respond("sharing.refresh", value)
            session.open(input)
            channel.clearRecorded()
        }
        suspend fun act(action: Action, button: ShareSession.Snapshot = view, confirmed: Boolean = false) =
            session.perform(action, button, confirmed) { input }
    }

    private val pending = """{"id":"art"}"""
    private val unmatched = """{"id":"art","unmatched":true}"""

    @TestFactory
    fun refusedPublishThenFailedChecks() = listOf("", unmatched).flatMap { original ->
        listOf("timeout", "unreached").flatMap { problem ->
            listOf("published", "empty", "pending", "unmatched", "account", "cloudflare").map { result ->
                dynamicTest("republish=${original.isNotEmpty()} $problem then $result") {
                    runTest {
                        with(Computer()) {
                            open(status(unanswered = original))
                            session.select(ShareAccess.CODE)
                            act(Action.Publish)
                            val retry = view
                            if (problem == "timeout") channel.fail("sharing.refresh", "timeout")
                            else channel.respond("sharing.refresh", status(unanswered = original, unavailable = true))
                            act(Action.Publish, retry)
                            assertEquals("storage_full", view.failed?.error?.reason)
                            assertTrue(view.plan.canRefresh)
                            session.select(ShareAccess.PUBLIC)
                            session.select(SharingTarget.CLOUDFLARE)
                            assertEquals(ShareAccess.CODE, view.plan.selected)
                            assertEquals(SharingTarget.KETTU, view.id.selection.target)
                            act(Action.Publish, retry)
                            act(Action.Publish)
                            channel.fail("sharing.refresh", "timeout")
                            session.open(input)
                            assertEquals(Availability.CheckFailed, view.availability)
                            assertEquals("storage_full", view.failed?.error?.reason)
                            channel.respondJson("sharing.refresh", "{}")
                            session.open(input)
                            assertEquals(Availability.CheckFailed, view.availability)
                            assertEquals("storage_full", view.failed?.error?.reason)
                            val answer = when (result) {
                                "published" -> status("code")
                                "pending" -> status(unanswered = pending)
                                "unmatched" -> status(unanswered = unmatched)
                                "account" -> status(account = "two")
                                "cloudflare" -> status(account = null)
                                else -> status()
                            }
                            channel.respond("sharing.refresh", answer)
                            session.open(input)
                            act(Action.Publish, retry)
                            assertNull(view.failed)
                            assertEquals(result == "published", view.plan.link)
                            assertEquals(result == "pending", view.availability == Availability.Pending)
                            assertEquals(result == "unmatched", session.unmatched)
                            assertEquals(listOf("sharing.publish", "sharing.refresh") +
                                List(3) { listOf("host.info", "sharing.refresh") }.flatten(), methods)
                            assertEquals(json("""{"id":"art","version":11,"target":"kettu","access":"code"}"""),
                                channel.recorded.first().params)
                        }
                    }
                }
            }
        }
    }

    @TestFactory
    fun staleRetries() = listOf(ShareAccess.PRIVATE, ShareAccess.CODE).flatMap { access ->
        listOf("account", "removed", "version", "policy", "permission", "connection", "choice", "destination",
            "pending", "unmatched", "published", "newer event").map { change ->
            dynamicTest("$access retry after $change") {
                runTest {
                    with(Computer()) {
                        open()
                        session.select(access)
                        act(Action.Publish)
                        val retry = view
                        if (change == "choice") session.select(ShareAccess.PUBLIC)
                        if (change == "destination") session.select(SharingTarget.CLOUDFLARE)
                        channel.handle("sharing.refresh") {
                            when (change) {
                                "version" -> input = input.copy(shown = 12)
                                "policy" -> input = input.copy(companyOff = true)
                                "permission" -> input = input.copy(allowed = false)
                                "connection" -> input = input.copy(connection = 2)
                                "newer event" -> event(status("private"))
                            }
                            when (change) {
                                "account" -> status(account = "two")
                                "removed" -> status(account = null)
                                "pending" -> status(unanswered = pending)
                                "unmatched" -> status(unanswered = unmatched)
                                "published" -> status("code")
                                else -> status()
                            }
                        }
                        repeat(2) { act(Action.Publish, retry) }
                        assertEquals(1, methods.count { it == "sharing.publish" })
                        assertEquals(if (change == "choice" || change == "destination") 0 else 1,
                            methods.count { it == "sharing.refresh" })
                        if (change == "newer event") assertEquals(ShareAccess.PRIVATE, session.page?.access)
                    }
                }
            }
        }
    }

    @Test
    fun sameRequestChecksOnceAndKeepsTheShownVersion() = runTest {
        with(Computer()) {
            open()
            input = input.copy(shown = 9)
            session.select(ShareAccess.CODE)
            act(Action.Publish)
            val retry = view
            input = input.copy(head = 12)
            channel.handle("sharing.refresh") { yield(); status(unanswered = """{"id":"other"}""") }
            channel.respondJson("sharing.publish", """{"status":${status("code")}}""")
            val jobs = List(2) { async { act(Action.Publish, retry) } }
            jobs.forEach { it.await() }
            assertEquals(listOf("sharing.publish", "sharing.refresh", "sharing.publish"), methods)
            val expected = json("""{"id":"art","target":"kettu","access":"code","version":9}""")
            assertEquals(listOf(expected, expected), channel.recorded.filter { it.method == "sharing.publish" }.map { it.params })
            assertTrue(view.plan.canSend)
        }
    }

    @Test
    fun lostReceiptAndUnmatchedNeedAFreshPress() = runTest {
        with(Computer()) {
            open()
            channel.fail("sharing.publish", "timeout")
            act(Action.Publish)
            assertEquals(SharePage.Head.PublishUnconfirmed, view.plan.head)
            session.select(SharingTarget.CLOUDFLARE)
            assertEquals(SharingTarget.KETTU, view.id.selection.target)
            val retry = view
            event(status(unanswered = pending))
            assertEquals(Availability.Pending, view.availability)
            act(Action.Publish)
            event(status(unanswered = unmatched))
            act(Action.Publish, retry)
            assertTrue(session.unmatched)
            assertEquals(listOf("sharing.publish"), methods)
            act(Action.Publish)
            channel.respond("sharing.refresh", status(unanswered = unmatched))
            act(Action.Publish)
            assertEquals(listOf("sharing.publish", "sharing.publish", "sharing.refresh"), methods)
            assertNull(view.failed)
        }
    }

    @Test
    fun cloudflareAndUpdateRetriesCheckAccountAndVersion() = runTest {
        with(Computer()) {
            open()
            session.select(SharingTarget.CLOUDFLARE)
            act(Action.Publish)
            channel.respond("sharing.refresh", status(cloud = "other"))
            act(Action.Publish)
            assertEquals(listOf("sharing.publish", "sharing.refresh"), methods)
            assertNull(view.failed)
            open(status("public"))
            input = input.copy(head = 12)
            channel.respondJson("sharing.update", """{"failed":"network"}""")
            act(Action.Update)
            val old = view
            assertEquals(Action.Update, old.failed?.what)
            channel.handle("sharing.refresh") { input = input.copy(head = 13); status("public") }
            act(Action.Update, old)
            act(Action.Update, old)
            assertEquals(listOf("sharing.update", "sharing.refresh"), methods)
            assertNull(view.failed)
            assertEquals(SharePage.Notice.Newer, view.plan.notice)
        }
    }

    @TestFactory
    fun heldCopiesAndSends() = listOf(
        Action.Access(ShareAccess.PRIVATE) to "sharing.setAccess", Action.Access(ShareAccess.PUBLIC) to "sharing.setAccess",
        Action.NewCode to "sharing.newCode", Action.Unpublish to "sharing.unpublish",
    ).map { (action, method) ->
        dynamicTest("old code withheld for $action") {
            runTest {
                with(Computer()) {
                    open(status("code"))
                    val before = view
                    val item = session.item(before, input)
                    assertTrue(item?.canSend == true && item.code != null)
                    val confirm = action == Action.Unpublish || action == Action.Access(ShareAccess.PUBLIC)
                    if (confirm) act(action)
                    assertTrue(methods.isEmpty())
                    channel.handle(method) {
                        val during = view
                        assertTrue(during.plan.open && during.plan.code)
                        assertEquals(ShareAccess.CODE, during.plan.selected)
                        assertEquals((action as? Action.Access)?.level, during.plan.spinner)
                        assertFalse(during.plan.canSend)
                        assertNull(session.item(before, input)?.code)
                        assertNotNull(session.item(during, input)?.url)
                        assertNull(session.item(during, input)?.code)
                        json("""{"failed":"network","unchanged":true}""")
                    }
                    act(action, before, true)
                    assertEquals(item, session.item(view, input))
                    assertNull(session.item(before, input))
                    if (confirm) act(action)
                    assertEquals(listOf(method), methods)
                    channel.fail(method, "timeout")
                    act(action, confirmed = true)
                    assertEquals(SharePage.Head.AccessUnconfirmed, view.plan.head)
                    assertFalse(view.plan.canSend)
                    assertNull(session.page?.code)
                    val uncertain = status("code", extra = ""","unconfirmed":"public"""", unavailable = true)
                    event(uncertain)
                    assertNull(session.page?.code)
                    assertNull(session.page?.openTo)
                    assertTrue(view.plan.canRefresh)
                    assertFalse(view.plan.code)
                    assertNotNull(session.item(view, input)?.url)
                    event(status("private"))
                    assertNull(session.item(view, input)?.code)
                    assertEquals(listOf(method, method), methods)
                }
            }
        }
    }

    @Test
    fun dragPastMiddleAndCancelNeverCommitIntermediateLevels() = runTest {
        with(Computer()) {
            open(status("public"))
            val start = view
            channel.respondJson("sharing.setAccess", """{"status":${status("private")}}""")
            for (level in listOf(ShareAccess.CODE, ShareAccess.PRIVATE)) {
                assertNull(start.plan.accessChange(level, ended = false))
            }
            assertNull(start.plan.accessChange(ShareAccess.PUBLIC, ended = true))
            assertTrue(methods.isEmpty())
            val final = start.plan.accessChange(ShareAccess.PRIVATE, ended = true)!!
            repeat(2) { act(final, start) }
            assertEquals(listOf("sharing.setAccess"), methods)
            assertEquals(json("""{"id":"art","access":"private"}"""), channel.lastRequest?.params)
        }
    }

    @Test
    fun reconnectRereadsCapabilityAndSeparatesUnknownFromSignedOut() = runTest {
        with(Computer()) {
            open()
            val old = view
            input = input.copy(connection = 2)
            act(Action.Publish, old)
            channel.respondJson("host.info", "{}")
            session.open(input)
            assertEquals(Availability.Unsupported, view.availability)
            channel.fail("host.info", "forbidden")
            session.open(input)
            assertEquals(Availability.Forbidden, view.availability)
            assertEquals(listOf("host.info", "host.info"), methods)
            channel.respondJson("host.info", """{"sharing":true}""")
            open(json("""{"kettu":{"account":{"email":"one@example.invalid"}},"published":[]}"""))
            assertEquals(Availability.Unreached, view.availability)
            open(json("""{"kettu":{},"published":[]}"""))
            assertEquals(SharePage.Note.SignInOrCloudflare, view.plan.note)
            open(status(unavailable = true))
            assertEquals(SharingTarget.KETTU, view.id.selection.target)
            assertTrue(view.plan.canRefresh)
            act(Action.Publish)
            assertTrue(methods.isEmpty())
        }
    }
}
