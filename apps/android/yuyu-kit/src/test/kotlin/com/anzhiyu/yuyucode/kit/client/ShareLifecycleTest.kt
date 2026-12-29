package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.client.ShareSession.Availability
import com.anzhiyu.yuyucode.kit.core.AskingChannel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.PlacedAnswer
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class ShareLifecycleTest {
    private fun json(text: String) = YuyuJson.parseToJsonElement(text).jsonObject
    private val pending = """{"id":"art"}"""
    private val unmatched = """{"id":"art","unmatched":true}"""

    private fun status(
        page: String = "", account: String = "one", offline: Boolean = false, unanswered: String = "",
        cloud: String = "cf", extra: String = "", code: String? = "abcd", version: Int = 11,
        url: String = "https://example.invalid",
    ): JsonObject {
        val record = if (page.isEmpty()) "" else """
            {"id":"art","version":$version,"url":"$url","publishedAt":1,
             "access":"$page","code":${JsonPrimitive(code)}$extra}
        """
        return json("""{"kettu":{"account":{"email":"$account@example.invalid"},"offered":true,"unreached":$offline},
            "cloudflare":{"accountId":"$cloud","subdomain":"demo"},"published":[$record],"unanswered":[$unanswered]}""")
    }

    private inner class Computer(scope: CoroutineScope) {
        val channel = FixtureChannel().respondJson("host.info", """{"sharing":true}""")
        var place = 1L
        private val transport = object : HostChannel by channel {
            override suspend fun requestPlaced(method: String, params: JsonObject) =
                PlacedAnswer(channel.request(method, params), place)
        }
        val client = HostClient(AskingChannel(transport, scope), cloudSharing = true)
        var input = ShareSession.Input(11, 11, true, 1, true, false)
        var viewer = ShareSession("art", client)
        val view get() = viewer.snapshot(input)
        val writes get() = channel.recorded.filter { it.method !in setOf("sharing.status", "sharing.refresh", "host.info") }

        suspend fun open(answer: JsonObject, newViewer: Boolean = false) {
            if (newViewer) {
                viewer.close()
                viewer = ShareSession("art", client)
                channel.respond("sharing.status", answer)
                viewer.prefetch()
            }
            channel.respond("sharing.refresh", answer)
            viewer.open(input)
        }

        fun push(value: JsonObject, order: Long) {
            viewer.receive(HostEvent("sharing.changed", json("""{"status":$value}"""), order))
        }

        suspend fun press(action: Action, from: ShareSession.Snapshot = view) =
            viewer.perform(action, from, confirmed = true) { input }

        fun onlyAddress() {
            assertTrue(view.plan.open)
            val item = requireNotNull(viewer.item(view, input))
            assertEquals("https://example.invalid", item.url)
            assertNull(item.code)
            assertFalse(item.canSend)
            assertNull(viewer.page?.code)
        }
    }

    @Test
    fun aSlowRetryAfterAPrefetchTimeoutCanPublishOnlyOnceReady() = runTest {
        with(Computer(backgroundScope)) {
            channel.fail("sharing.status", "timeout")
            assertTrue(runCatching { viewer.prefetch() }.isFailure)
            val retry = CompletableDeferred<JsonObject>()
            channel.handle("sharing.refresh") { retry.await() }
            val opening = launch(start = CoroutineStart.UNDISPATCHED) { viewer.open(input) }
            val loading = view
            assertEquals(Availability.Loading, loading.availability)
            press(Action.Publish)
            assertTrue(writes.isEmpty())

            retry.complete(status())
            opening.join()
            assertEquals(Availability.Ready, view.availability)
            press(Action.Publish, loading)
            assertTrue(writes.isEmpty())
            channel.respondJson("sharing.publish", """{"status":${status("private")}}""")
            press(Action.Publish)
            assertEquals(listOf("sharing.publish"), writes.map { it.method })
        }
    }

    @Test
    fun anEarlierPrefetchCannotOverruleTheOpenSheet() = runTest {
        with(Computer(backgroundScope)) {
            val slow = CompletableDeferred<Unit>()
            channel.handle("sharing.status") {
                slow.await()
                throw HostRpcException("forbidden", "forbidden")
            }
            val first = launch(start = CoroutineStart.UNDISPATCHED) { viewer.prefetch() }
            open(status())
            slow.complete(Unit)
            first.join()
            assertEquals(Availability.Ready, view.availability)
        }
    }

    @Test
    fun anOldHostReportingAnUnsupportedCloudPageCannotEnablePublishing() = runTest {
        val channel = FixtureChannel().respondJson("host.info", """{"sharing":true}""")
            .respond("sharing.status", status("private"))
        val viewer = ShareSession("art", HostClient(channel, cloudSharing = false))
        val input = ShareSession.Input(11, 11, false, 1, true, false)
        viewer.open(input)
        assertEquals(Availability.Forbidden, viewer.snapshot(input).availability)
    }

    @TestFactory
    fun reopenWhileFirstPublishIsHidden() = listOf("public", "cloudflare").flatMap { target ->
        listOf("same", "private", "newer", "account", "unmatched").map { change ->
            dynamicTest("$target first publish then $change") {
                runTest {
                    with(Computer(backgroundScope)) {
                        val previous = if (change == "unmatched") unmatched else ""
                        open(status(unanswered = previous))
                        if (target == "cloudflare") viewer.select(SharingTarget.CLOUDFLARE)
                        else viewer.select(ShareAccess.PUBLIC)
                        val answer = CompletableDeferred<JsonObject>()
                        channel.handle("sharing.publish") {
                            if (writes.size == 1) answer.await() else json("""{"failed":"storage_full"}""")
                        }
                        val first = viewer.submit(backgroundScope, Action.Publish, view, false) { input }
                        assertEquals(1, writes.size)
                        viewer.close()
                        input = input.copy(connection = null)
                        assertNotEquals(Availability.Ready, view.availability)
                        input = input.copy(connection = 2, head = 12, shown = if (change == "newer") 12 else 11)
                        val empty = if (change == "account") status(account = "two", cloud = "cf2")
                            else status(unanswered = previous)
                        open(empty, newViewer = true)
                        viewer.select(SharingTarget.KETTU)
                        viewer.select(if (change == "same") ShareAccess.PUBLIC else ShareAccess.PRIVATE)
                        val whileWaiting = view
                        press(Action.Publish)
                        push(status(unanswered = unmatched), 1)
                        press(Action.Publish)
                        val extra = if (target == "cloudflare") ""","target":"cloudflare"""" else ""
                        place = 2
                        answer.complete(json("""{"status":${status("public", extra = extra)}}"""))
                        first.join()
                        press(Action.Publish, whileWaiting)
                        assertEquals(1, writes.size)
                        assertEquals("sharing.publish", writes.single().method)
                        assertEquals(Availability.Pending, whileWaiting.availability)
                        assertTrue(view.plan.link)
                        assertEquals(if (target == "cloudflare") SharingTarget.CLOUDFLARE else SharingTarget.KETTU,
                            viewer.page?.target)
                    }
                }
            }
        }
    }

    @Test
    fun lateRefusalReleasesOnlyThatArtifactAndInvalidatesHeldButtons() = runTest {
        with(Computer(backgroundScope)) {
            open(status())
            val refused = CompletableDeferred<JsonObject>()
            channel.handle("sharing.publish") {
                if (writes.size == 1) refused.await() else json("""{"failed":"storage_full"}""")
            }
            val first = viewer.submit(backgroundScope, Action.Publish, view, false) { input }
            open(status(), newViewer = true)
            val held = view
            val other = ShareSession("other", client)
            other.open(input)
            other.perform(Action.Publish, other.snapshot(input)) { input }
            with(Computer(backgroundScope)) {
                channel.respondJson("sharing.publish", """{"failed":"storage_full"}""")
                open(status())
                press(Action.Publish)
                assertEquals(1, writes.size)
            }
            refused.complete(json("""{"failed":"storage_full"}"""))
            first.join()
            press(Action.Publish, held)
            assertEquals(2, writes.size)
            press(Action.Publish)
            assertEquals(3, writes.size)
        }
    }

    @Test
    fun lostPublishWaitsForEvidenceAndOnlyANewPressCanRepublish() = runTest {
        with(Computer(backgroundScope)) {
            open(status(unanswered = unmatched))
            channel.fail("sharing.publish", "offline")
            press(Action.Publish)
            input = input.copy(connection = 2, shown = 12, head = 12)
            open(status(), newViewer = true)
            press(Action.Publish)
            push(status(unanswered = unmatched), 1)
            press(Action.Publish)
            open(status(unanswered = unmatched, account = "two"))
            press(Action.Publish)
            assertEquals(1, writes.size)
            push(status(unanswered = pending), 2)
            val held = view
            push(status(unanswered = unmatched), 3)
            press(Action.Publish, held)
            assertTrue(viewer.unmatched)
            assertEquals(1, writes.size)
            press(Action.Publish)
            assertEquals(2, writes.size)
        }
    }

    private val changes = listOf(
        Action.Access(ShareAccess.PRIVATE) to "sharing.setAccess",
        Action.Access(ShareAccess.PUBLIC) to "sharing.setAccess",
        Action.NewCode to "sharing.newCode", Action.Unpublish to "sharing.unpublish",
    )

    @TestFactory
    fun unchangedRefreshAfterLostWrite() = changes.map { (action, method) ->
        dynamicTest("busy computer returns the original code after $action") {
            runTest {
                with(Computer(backgroundScope)) {
                    open(status("code"))
                    channel.fail(method, "timeout")
                    press(action)
                    onlyAddress()
                    open(status("code"), newViewer = true)
                    assertEquals("sharing.refresh", channel.lastRequest?.method)
                    assertEquals(Availability.Ready, view.availability)
                    onlyAddress()
                    // An upload ahead of the change can finish without changing access.
                    open(status("code", version = 12))
                    onlyAddress()
                    open(status("code", code = "past", version = 11))
                    onlyAddress()
                    press(action)
                    assertEquals(listOf(method), writes.map { it.method })

                    when (action) {
                        is Action.Access -> {
                            open(status(action.level.rawValue, code = null, version = 12))
                            assertEquals(action.level, viewer.page?.openTo)
                        }
                        Action.NewCode -> {
                            open(status("code", code = "new1", version = 12))
                            assertEquals("new1", viewer.item(view, input)?.code)
                            assertTrue(view.plan.canSend)
                        }
                        Action.Unpublish -> {
                            open(status())
                            assertNull(viewer.page)
                            assertEquals(Availability.Ready, view.availability)
                        }
                        else -> error("Unexpected change")
                    }
                }
            }
        }
    }

    @TestFactory
    fun confirmedAfterHostWithholdsCode() = changes.map { (action, method) ->
        dynamicTest("computer clears its pending marker after $action") {
            runTest {
                with(Computer(backgroundScope)) {
                    open(status("code"))
                    channel.fail(method, "timeout")
                    press(action)
                    val widest = if (action == Action.Access(ShareAccess.PUBLIC)) "public" else "code"
                    open(status("code", code = null, extra = ""","unconfirmed":"$widest""""), newViewer = true)
                    onlyAddress()
                    open(status("code", offline = true))
                    onlyAddress()
                    // The computer finished checking and the change did not take effect.
                    open(status("code"))
                    assertEquals("abcd", viewer.item(view, input)?.code)
                    assertTrue(view.plan.canSend)
                    assertEquals(listOf(method), writes.map { it.method })
                }
            }
        }
    }

    @Test
    fun pendingEventCanArriveBeforeTheLostReply() = runTest {
        with(Computer(backgroundScope)) {
            open(status("code"))
            channel.handle("sharing.newCode") {
                push(status("code", code = null, extra = ""","unconfirmed":"code""""), 2)
                error("Reply lost")
            }
            press(Action.NewCode)
            onlyAddress()
            place = 2
            open(status("code"))
            assertEquals("abcd", viewer.item(view, input)?.code)
            assertEquals(1, writes.size)
        }
    }

    @Test
    fun onlyARefreshStartedAfterThePendingEventCanConfirmRefusal() = runTest {
        with(Computer(backgroundScope)) {
            open(status("code"))
            channel.fail("sharing.newCode", "timeout")
            press(Action.NewCode)
            channel.handle("sharing.refresh") {
                push(status("code", code = null, extra = ""","unconfirmed":"code""""), 3)
                place = 3
                status("code")
            }
            viewer.open(input)
            onlyAddress()
            push(status("code", code = "past"), 2)
            onlyAddress()
            open(status("code", offline = true))
            onlyAddress()
            open(status("code"))
            assertEquals("abcd", viewer.item(view, input)?.code)
            assertTrue(view.plan.canSend)
            assertEquals(listOf("sharing.newCode"), writes.map { it.method })
        }
    }

    @TestFactory
    fun pendingOutsideRefresh() = listOf("push", "prefetch").map { source ->
        dynamicTest("pending code seen only by $source before refusal") {
            runTest {
                with(Computer(backgroundScope)) {
                    open(status("code"))
                    channel.fail("sharing.newCode", "timeout")
                    press(Action.NewCode)
                    val marked = status("code", code = null, extra = ""","unconfirmed":"code"""", version = 12)
                    if (source == "push") {
                        push(marked, 3)
                    } else {
                        viewer.close()
                        viewer = ShareSession("art", client)
                        place = 3
                        channel.respond("sharing.status", marked)
                        viewer.prefetch()
                    }
                    place = 2
                    open(status("code", version = 12))
                    onlyAddress()
                    place = 4
                    open(status("code", version = 11))
                    onlyAddress()
                    push(status("code", version = 12), 5)
                    onlyAddress()
                    place = 5
                    open(status("code", version = 12))
                    assertEquals("abcd", viewer.item(view, input)?.code)
                    assertTrue(view.plan.canSend)
                    assertEquals(listOf("sharing.newCode"), writes.map { it.method })
                }
            }
        }
    }

    @Test
    fun unrelatedChecksCannotSettleALostCodeChange() = runTest {
        with(Computer(backgroundScope)) {
            open(status("code"))
            channel.fail("sharing.newCode", "timeout")
            press(Action.NewCode)
            val waiting = ""","unconfirmed":"code""""
            open(status("code", account = "two", code = null, extra = waiting))
            open(status("code", account = "two", code = "two2"))
            onlyAddress()
            channel.respond("sharing.refresh", status("code", code = "new1"))
            ShareSession("other", client).open(input)
            onlyAddress()
            place = 3
            open(status("code", version = 10, code = "past"))
            onlyAddress()
            push(status("code", code = null, extra = waiting), 2)
            push(status("code", code = null, extra = waiting, version = 10), 4)
            push(status("code", code = null, extra = waiting, offline = true), 5)
            push(status("code", code = null, extra = waiting + ""","otherAccount":true"""), 6)
            push(status("code", code = null, extra = waiting, url = "https://else.invalid"), 7)
            place = 7
            open(status("code"))
            onlyAddress()
            assertEquals(1, writes.size)
        }
    }

    @TestFactory
    fun staleCacheAfterLostWrite() = changes.map { (action, method) ->
        dynamicTest("offline cache after $action") {
            runTest {
                with(Computer(backgroundScope)) {
                    open(status("code"))
                    val held = view
                    channel.fail(method, "timeout")
                    press(action)
                    onlyAddress()
                    push(status("code"), 1)
                    onlyAddress()
                    push(status("code", offline = true), 2)
                    onlyAddress()
                    place = 2
                    open(status("code", offline = true), newViewer = true)
                    onlyAddress()
                    open(status("code", account = "two", extra = ""","otherAccount":true"""))
                    onlyAddress()
                    push(status("code"), 3)
                    onlyAddress()
                    assertNull(viewer.item(held, input))
                    place = 4
                    open(status("code", code = "new1"))
                    push(status("code"), 4)
                    assertEquals("new1", viewer.item(view, input)?.code)
                    assertTrue(view.plan.canSend)
                    assertEquals(listOf(method), writes.map { it.method })
                }
            }
        }
    }

    @Test
    fun eventAndRefreshAreOrderedByReceiptInsteadOfUiDispatch() = runTest {
        with(Computer(backgroundScope)) {
            open(status("code"))
            channel.fail("sharing.newCode", "timeout")
            press(Action.NewCode)
            channel.handle("sharing.refresh") {
                push(status("code"), 2)
                place = 2
                status("code", code = "new1")
            }
            viewer.open(input)
            assertEquals("new1", viewer.page?.code)
            channel.handle("sharing.refresh") {
                push(status("private"), 3)
                status("code")
            }
            viewer.open(input)
            assertEquals(ShareAccess.PRIVATE, viewer.page?.access)
            push(status("code"), 2)
            assertFalse(view.plan.canSend)
            assertEquals(1, writes.size)
        }
    }

    @Test
    fun lateWriteCannotMakeANewerOfflineCacheAuthoritative() = runTest {
        with(Computer(backgroundScope)) {
            open(status("code"))
            channel.handle("sharing.newCode") {
                push(status("code", offline = true), 3)
                place = 2
                json("""{"status":${status("code", code = "new1")}}""")
            }
            press(Action.NewCode)
            onlyAddress()
            place = 4
            open(status("code", code = "new1"))
            assertEquals("new1", viewer.item(view, input)?.code)
            assertEquals(1, writes.size)
        }
    }

    @Test
    fun confirmedWriteBlocksHeldItemsBeforeNextDispatchAndRefusalRestoresThem() = runTest {
        for ((action, method) in changes.filter { it.first == Action.Unpublish || it.first == Action.Access(ShareAccess.PUBLIC) }) {
            with(Computer(backgroundScope)) {
                open(status("code"))
                val held = view
                viewer.perform(action, held, confirmed = false) { input }
                assertEquals("abcd", viewer.item(held, input)?.code)
                assertTrue(writes.isEmpty())
                val answer = CompletableDeferred<JsonObject>()
                channel.handle(method) { answer.await() }
                val job = viewer.submit(backgroundScope, action, held, true) { input }
                assertNull(viewer.item(held, input)?.code)
                assertFalse(view.plan.canSend)
                answer.complete(json("""{"failed":"network","unchanged":true}"""))
                job.join()
                assertNull(viewer.item(held, input))
                assertEquals("abcd", viewer.item(view, input)?.code)
                assertTrue(view.plan.canSend)
                assertEquals(1, writes.size)
            }
        }
    }

    @TestFactory
    fun reenterDuringChanges() = changes.map { (action, method) ->
        dynamicTest("reopen before $action answers") {
            runTest {
                with(Computer(backgroundScope)) {
                    open(status("code"))
                    val held = view
                    val reply = CompletableDeferred<JsonObject>()
                    channel.handle(method) { reply.await() }
                    val job = viewer.submit(backgroundScope, action, held, true) { input }
                    assertNull(viewer.item(held, input))
                    open(status("code", offline = true), newViewer = true)
                    val waiting = view
                    assertTrue(waiting.plan.open)
                    assertFalse(waiting.plan.canSend)
                    assertNull(viewer.item(waiting, input)?.code)
                    press(action)
                    reply.complete(json("""{"failed":"network"}"""))
                    job.join()
                    onlyAddress()
                    open(status("code", offline = true), newViewer = true)
                    onlyAddress()
                    assertEquals(listOf(method), writes.map { it.method })
                    open(status("private"))
                    assertNull(viewer.page?.unconfirmed)
                    assertNull(viewer.item(held, input))
                }
            }
        }
    }

    @Test
    fun hostUnconfirmedSurvivesOfflineCacheWithoutRestrictingUntouchedPages() = runTest {
        with(Computer(backgroundScope)) {
            open(status("code", offline = true))
            assertEquals("abcd", viewer.item(view, input)?.code)
            assertTrue(view.plan.canSend)
            push(status("code", extra = ""","unconfirmed":"code""""), 2)
            onlyAddress()
            place = 3
            open(status("code", offline = true), newViewer = true)
            onlyAddress()
            open(status("code"))
            assertTrue(view.plan.canSend)
            assertTrue(writes.isEmpty())
        }
    }

    @Test
    fun newPageOrNewUnmatchedAfterLostReceiptRequiresANewPress() = runTest {
        for (found in listOf(true, false)) {
            with(Computer(backgroundScope)) {
                open(status())
                channel.fail("sharing.publish", "timeout")
                press(Action.Publish)
                val stale = view
                open(status(), newViewer = true)
                press(Action.Publish)
                assertEquals(Availability.Pending, view.availability)
                open(if (found) status("private") else status(unanswered = unmatched))
                assertEquals(Availability.Ready, view.availability)
                assertEquals(found, view.plan.link)
                assertEquals(!found, viewer.unmatched)
                press(Action.Publish, stale)
                assertEquals(1, writes.size)
                press(Action.Publish)
                assertEquals(if (found) 1 else 2, writes.size)
            }
        }
    }

    @Test
    fun cloudflareRetryIgnoresAnUnrelatedCloudOutage() = runTest {
        with(Computer(backgroundScope)) {
            open(status(offline = true))
            viewer.select(SharingTarget.CLOUDFLARE)
            channel.respondJson("sharing.publish", """{"failed":"storage_full"}""")
            press(Action.Publish)
            assertFalse(view.plan.canRefresh)
            assertEquals(listOf(SharePage.Button.Retry), view.plan.buttons)
            press(Action.Publish)
            assertEquals(2, writes.size)
            assertEquals(2, channel.recorded.count { it.method == "sharing.refresh" })
            assertEquals(writes.first().params, writes.last().params)
            open(status("public", offline = true, extra = ""","target":"cloudflare","otherAccount":true"""))
            assertEquals(SharePage.Notice.OtherAccount, view.plan.notice)
            assertFalse(view.plan.canRefresh)
            press(Action.Unpublish)
            assertEquals(2, writes.size)
        }
    }

    @Test
    fun missingPublishedIsNotAnEmptyRetryCheck() = runTest {
        with(Computer(backgroundScope)) {
            open(status())
            channel.respondJson("sharing.publish", """{"failed":"storage_full"}""")
            press(Action.Publish)
            val retry = view
            channel.respondJson("sharing.refresh", """{"kettu":{"account":{"email":"one@example.invalid"},"offered":true}}""")
            press(Action.Publish, retry)
            press(Action.Publish)
            viewer.open(input)
            assertEquals("storage_full", view.failed?.error?.reason)
            assertEquals(Availability.CheckFailed, view.availability)
            assertEquals(1, writes.size)
            open(json("""{"kettu":{},"published":[]}"""))
            assertEquals(Availability.Ready, view.availability)
            assertNull(view.failed)
        }
    }

    @Test
    fun policyKeepsOnlyTheExplanationButExistingPagesCanBeWithdrawn() = runTest {
        with(Computer(backgroundScope)) {
            input = input.copy(companyOff = true)
            open(status(offline = true, unanswered = unmatched))
            assertEquals(SharePage.Note.CompanyOff, view.plan.note)
            assertFalse(view.plan.canRefresh)
            assertNull(view.plan.notice)
            assertTrue(view.plan.buttons.isEmpty())
            open(status("code", offline = true))
            assertEquals("abcd", viewer.item(view, input)?.code)
            channel.respondJson("sharing.unpublish", """{"status":${status()}}""")
            press(Action.Unpublish)
            assertEquals(listOf("sharing.unpublish"), writes.map { it.method })
        }
    }
}
