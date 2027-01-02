package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.PlacedAnswer
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxChangedPayload
import com.anzhiyu.yuyucode.kit.model.AgentInboxDone
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.CachedLists
import com.anzhiyu.yuyucode.kit.model.HostedAgentInboxItem
import com.anzhiyu.yuyucode.kit.model.InboxArchiveState
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.StepRoundSessionRef
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AgentInboxStoreListTest {
    private fun host(channel: HostChannel, key: Int = 42) = HostModel(
        knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { key.toByte() }),
        channel = channel, deviceCache = null, dispatcher = Dispatchers.Unconfined, nowMs = { 10_000L },
    )

    private fun message(id: String) = AgentInboxItem(
        id = id, sessionId = "s", kind = AgentInboxKind.HAND_OFF,
        renderKind = AgentInboxRenderKind.QUESTION, title = id, unread = true,
    )

    private fun response(vararg items: AgentInboxItem) = buildJsonObject {
        put("items", JsonArray(items.map { YuyuJson.encodeToJsonElement(it) }))
        put("muted", JsonArray(emptyList()))
    }

    @Test
    fun markAllReadsOncePerOnlineComputerAndOnlyRollsBackUnchangedMessagesOnFailure() = runTest {
        val gate = CompletableDeferred<Unit>()
        val accepted = FixtureChannel().handle("agentInbox.markAllRead") {
            gate.await()
            buildJsonObject { put("count", 2) }
        }
        val failed = FixtureChannel().handle("agentInbox.markAllRead") {
            gate.await()
            error("disconnected")
        }.respond("agentInbox.list", response(message("a"), message("b")))
        val offline = FixtureChannel()
        val first = host(accepted)
        val second = host(failed, 43)
        val third = host(offline, 44)
        val hosts = listOf(first, second, third)
        try {
            third.loadOfflineDemoLists(CachedLists(savedAt = 0L), lastOnlineAtMs = 0L)
            val store = AgentInboxStore(this)
            fun unread(host: HostModel, id: String) = store.state.value.itemFor(host.id, id)?.unread
            for (host in hosts) for (id in listOf("a", "b")) {
                store.receive(host.id, AgentInboxChangedPayload(item = message(id)))
            }
            store.markAllRead(hosts)
            assertEquals(false, unread(first, "a"))
            assertEquals(false, unread(second, "b"))
            assertEquals(true, unread(third, "a"))
            testScheduler.runCurrent()
            store.load(second)
            assertEquals(false, unread(second, "b"))
            store.receive(second.id, AgentInboxChangedPayload(item = message("b").copy(unread = false)))
            store.receive(first.id, AgentInboxChangedPayload(item = message("new")))
            store.receive(first.id, AgentInboxChangedPayload(item = message("b").copy(title = "Updated")))
            store.markAllRead(hosts)
            store.receive(first.id, AgentInboxChangedPayload(allRead = true))
            assertEquals(true, unread(first, "new"))
            assertEquals(true, unread(first, "b"))
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(false, unread(first, "a"))
            assertEquals(true, unread(first, "new"))
            assertEquals(true, unread(second, "a"))
            assertEquals(false, unread(second, "b"))
            for (channel in listOf(accepted, failed)) {
                assertTrue(channel.recorded.single { it.method == "agentInbox.markAllRead" }.params.isEmpty())
                assertFalse(channel.recorded.any { it.method == "agentInbox.markRead" })
            }
            assertFalse(offline.recorded.any { it.method == "agentInbox.markAllRead" })
        } finally {
            gate.complete(Unit)
            hosts.forEach { it.stop() }
        }
    }

    @Test
    fun anEarlierSingleReadFailureCannotUndoTheLaterMarkAll() = runTest {
        for (singleFirst in listOf(true, false)) {
            val single = CompletableDeferred<Unit>()
            val all = CompletableDeferred<Unit>()
            val host = host(FixtureChannel().handle("agentInbox.markRead") {
                single.await()
                error("lost single receipt")
            }.handle("agentInbox.markAllRead") {
                all.await()
                buildJsonObject { put("count", 2) }
            })
            try {
                val store = AgentInboxStore(this)
                for (id in listOf("a", "b")) store.receive(host.id, AgentInboxChangedPayload(item = message(id)))
                store.markRead(host, "a")
                store.markAllRead(listOf(host))
                testScheduler.runCurrent()
                if (singleFirst) single.complete(Unit) else all.complete(Unit)
                testScheduler.runCurrent()
                if (singleFirst) all.complete(Unit) else single.complete(Unit)
                testScheduler.runCurrent()
                assertTrue(store.state.value.hostItems(host.id).none { it.unread })
            } finally {
                single.complete(Unit)
                all.complete(Unit)
                host.stop()
            }
        }
    }

    @Test
    fun missingOrUnsupportedMarkAllReceiptsLeaveTheMessagesUnread() = runTest {
        for (channel in listOf(
            FixtureChannel().fail("agentInbox.markAllRead", "unknown_method"),
            FixtureChannel().respond("agentInbox.markAllRead", buildJsonObject {}),
        )) {
            val host = host(channel)
            try {
                val store = AgentInboxStore(this)
                store.receive(host.id, AgentInboxChangedPayload(item = message("a")))
                store.markAllRead(listOf(host))
                testScheduler.runCurrent()
                assertTrue(store.state.value.itemFor(host.id, "a")!!.unread)
            } finally {
                host.stop()
            }
        }
    }

    @Test
    fun delayedAllReadEchoDoesNotConsumeNewMailOrSuppressAnIndependentRead() = runTest {
        val channel = object : HostChannel by FixtureChannel() {
            override suspend fun requestPlaced(method: String, params: JsonObject): PlacedAnswer =
                PlacedAnswer(buildJsonObject { put("count", 1) }, 7L)
        }
        for (echoArrives in listOf(true, false)) {
            val host = host(channel)
            try {
                val store = AgentInboxStore(this)
                store.receive(host.id, AgentInboxChangedPayload(item = message("old")))
                store.markAllRead(listOf(host))
                testScheduler.runCurrent()
                store.receive(host.id, AgentInboxChangedPayload(item = message("new")), order = 5L)
                if (echoArrives) store.receive(host.id, AgentInboxChangedPayload(allRead = true), order = 7L)
                assertTrue(store.state.value.itemFor(host.id, "new")!!.unread)
                store.receive(host.id, AgentInboxChangedPayload(allRead = true), order = 8L)
                assertFalse(store.state.value.itemFor(host.id, "new")!!.unread)
            } finally {
                host.stop()
            }
        }
    }

    @Test
    fun anIndependentMarkCanReachTheCollectorBeforeTheRequestCoroutineResumes() = runTest {
        val gate = CompletableDeferred<Unit>()
        val host = host(object : HostChannel by FixtureChannel() {
            override suspend fun requestPlaced(method: String, params: JsonObject): PlacedAnswer {
                gate.await()
                return PlacedAnswer(buildJsonObject { put("count", 1) }, 7L)
            }
        })
        try {
            val store = AgentInboxStore(this)
            store.receive(host.id, AgentInboxChangedPayload(item = message("old")))
            store.markAllRead(listOf(host))
            testScheduler.runCurrent()
            store.receive(host.id, AgentInboxChangedPayload(item = message("before")), order = 8L)
            store.receive(host.id, AgentInboxChangedPayload(allRead = true), order = 9L)
            store.receive(host.id, AgentInboxChangedPayload(item = message("after")), order = 10L)
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertFalse(store.state.value.itemFor(host.id, "before")!!.unread)
            assertTrue(store.state.value.itemFor(host.id, "after")!!.unread)
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun losingTheConnectionRollsBackUnreadItemsUnlessTheirReadWasConfirmed() = runTest {
        val gate = CompletableDeferred<Unit>()
        val host = host(FixtureChannel().handle("agentInbox.markAllRead") {
            gate.await()
            error("disconnected")
        })
        try {
            val store = AgentInboxStore(this)
            store.receive(host.id, AgentInboxChangedPayload(item = message("a")))
            store.receive(host.id, AgentInboxChangedPayload(item = message("b")))
            store.markAllRead(listOf(host))
            testScheduler.runCurrent()
            store.receive(host.id, AgentInboxChangedPayload(item = message("b").copy(unread = false)))
            host.loadOfflineDemoLists(CachedLists(savedAt = 0L), lastOnlineAtMs = 0L)
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertTrue(store.state.value.itemFor(host.id, "a")!!.unread)
            assertFalse(store.state.value.itemFor(host.id, "b")!!.unread)
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun removedComputerCannotRollBackAnIdenticalOptimisticReadOnItsReplacement() = runTest {
        val gate = CompletableDeferred<Unit>()
        val old = host(FixtureChannel().handle("agentInbox.markAllRead") { gate.await(); error("old owner") })
        val replacement = host(FixtureChannel().respond("agentInbox.markAllRead", buildJsonObject { put("count", 0) }))
        try {
            val store = AgentInboxStore(this)
            for (host in listOf(old, replacement)) {
                store.receive(host.id, AgentInboxChangedPayload(item = message("a")))
                store.markAllRead(listOf(host))
                testScheduler.runCurrent()
                if (host === old) store.removeHost(host.id)
            }
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertFalse(store.state.value.itemFor(replacement.id, "a")!!.unread)
            store.receive(replacement.id, AgentInboxChangedPayload(item = message("new")))
            store.receive(replacement.id, AgentInboxChangedPayload(allRead = true))
            assertFalse(store.state.value.itemFor(replacement.id, "new")!!.unread)
        } finally {
            gate.complete(Unit)
            old.stop()
            replacement.stop()
        }
    }

    @Test
    fun archivingAnAlreadyAnsweredMessageDoesNotOfferUndoForSomeoneElsesDecision() = runTest {
        val question = message("question")
        val answered = question.copy(
            status = AgentInboxStatus.DONE, unread = false,
            done = AgentInboxDone(AgentInboxAnswer.Decline, 2_000.0, "Declined"),
        )
        val channel = FixtureChannel().handle("agentInbox.archive") {
            buildJsonObject { put("item", YuyuJson.encodeToJsonElement(answered)) }
        }
        val host = host(channel)
        try {
            val store = AgentInboxStore(this)
            store.receive(host.id, AgentInboxChangedPayload(item = question))
            val receipt = store.archive(host, question.id, reviewed = question)
            assertEquals(answered, store.state.value.itemFor(host.id, question.id))
            assertTrue(receipt.isFailure)
        } finally {
            host.stop()
        }
    }

    @Test
    fun aConsumedFollowUpCannotBeSentAgainBeforeTheButtonRefreshes() = runTest {
        val channel = FixtureChannel().respondOk("sessions.queue")
        val host = host(channel)
        try {
            val store = AgentInboxStore(this)
            val closed = message("report").copy(status = AgentInboxStatus.DONE)
            store.receive(host.id, AgentInboxChangedPayload(item = closed))
            store.editDraft(host.id, closed.id) { it.copy(text = "Please continue") }
            val sent = store.draft(host.id, closed.id)
            assertTrue(store.sendFollowUp(host, closed, sent).isSuccess)
            assertFalse(store.sendFollowUp(host, closed, sent).isSuccess)
            store.editDraft(host.id, closed.id) { it.copy(text = sent.text) }
            val fresh = store.draft(host.id, closed.id)
            assertFalse(store.sendFollowUp(host, closed, sent).isSuccess)
            assertEquals(1, channel.recorded.count { it.method == "sessions.queue" })
            assertTrue(store.sendFollowUp(host, closed, fresh).isSuccess)
            assertEquals(2, store.localReplies(host.id, closed.id).size)
        } finally {
            host.stop()
        }
    }

    @Test
    fun removalReceiptCannotDeleteAnItemAlreadyRestoredOnAnotherDevice() = runTest {
        val gate = CompletableDeferred<Unit>()
        val original = message("report")
        val host = host(FixtureChannel().handle("agentInbox.removeSender") {
            gate.await()
            buildJsonObject {
                put("removedIds", YuyuJson.encodeToJsonElement(listOf(original.id)))
                put("undoUntil", 12_000L)
            }
        })
        try {
            val store = AgentInboxStore(this)
            store.receive(host.id, AgentInboxChangedPayload(item = original, muted = emptyList()))
            val thread = store.state.value.senderThreads().single()
            val remove = async(start = CoroutineStart.UNDISPATCHED) { store.removeSender(host, thread) }
            store.receive(host.id, AgentInboxChangedPayload(removedId = original.id))
            store.receive(host.id, AgentInboxChangedPayload(item = original))
            store.editDraft(host.id, original.id) { it.copy(text = "New draft") }
            gate.complete(Unit)
            assertTrue(remove.await().isSuccess)
            assertEquals(original, store.state.value.itemFor(host.id, original.id))
            assertEquals("New draft", store.draft(host.id, original.id).text)
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun restoreReceiptCannotReopenAQuestionAlreadyAnsweredAfterTheRestoreEvent() = runTest {
        val gate = CompletableDeferred<Unit>()
        val original = message("question")
        val host = host(FixtureChannel().handle("agentInbox.restoreSender") {
            gate.await()
            response(original)
        })
        try {
            val store = AgentInboxStore(this)
            store.receive(host.id, AgentInboxChangedPayload(item = original, muted = emptyList()))
            val thread = store.state.value.senderThreads().single()
            store.receive(host.id, AgentInboxChangedPayload(removedId = original.id))
            val restore = async(start = CoroutineStart.UNDISPATCHED) {
                store.restoreSender(host, thread, emptyMap())
            }
            store.receive(host.id, AgentInboxChangedPayload(item = original))
            val done = original.copy(status = AgentInboxStatus.DONE, updatedAt = 42.0)
            store.receive(host.id, AgentInboxChangedPayload(item = done))
            gate.complete(Unit)
            assertTrue(restore.await().isSuccess)
            assertEquals(done, store.state.value.itemFor(host.id, original.id))
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun openingOneReportShowsOnlyThatReportAsReadUntilTheChatAppears() = runTest {
        val first = message("a").copy(
            botId = "bot", kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT, title = "Build",
        )
        val second = first.copy(id = "b", title = "Deploy")
        val store = AgentInboxStore(this)
        val channel = FixtureChannel().handle("agentInbox.markRead") { params ->
            assertEquals(JsonPrimitive(first.id), params["id"])
            buildJsonObject { put("item", YuyuJson.encodeToJsonElement(first.copy(unread = false))) }
        }
        val host = host(channel)
        try {
            fun receive(item: AgentInboxItem) = store.receive(host.id, AgentInboxChangedPayload(item = item))
            channel.handle("bots.show") { params ->
                if (params["botId"] == JsonPrimitive("bot")) {
                    // A visible Bot without a named chat shows its default session on the host.
                    receive(first.copy(unread = false))
                    receive(second.copy(unread = false))
                }
                buildJsonObject {}
            }
            host.botScreens.reconnected()
            receive(first)
            receive(second)
            store.markRead(host, first.id)
            testScheduler.runCurrent()
            val list = java.util.UUID.randomUUID()
            host.botAppear(list, "bot", null)
            host.botScreens.settle()
            assertEquals(false, store.state.value.itemFor(host.id, first.id)?.unread)
            assertEquals(true, store.state.value.itemFor(host.id, second.id)?.unread)
            assertFalse(host.botScreens.isShowing("bot"))

            assertFalse(channel.recorded.any { it.method == "bots.show" && it.params["botId"] == JsonPrimitive("bot") })
            host.botDisappear(list)
            host.botAppear(java.util.UUID.randomUUID(), "bot", first.sessionId)
            host.botScreens.settle()
            assertTrue(host.botScreens.isShowing("bot"))
            assertEquals(false, store.state.value.itemFor(host.id, second.id)?.unread)
            assertEquals(JsonPrimitive(first.sessionId), channel.recorded.last { it.method == "bots.show" }.params["chatSessionId"])
        } finally {
            host.stop()
        }
    }

    @Test
    fun aFailedAutomaticReadWaitsForTheNextVisitInsteadOfRetryingItsRollback() = runTest {
        val channel = FixtureChannel().fail("agentInbox.markRead", "offline")
        val host = host(channel)
        try {
            val store = AgentInboxStore(this)
            val tracker = InboxDetailReadTracker()
            store.receive(host.id, AgentInboxChangedPayload(item = message("q")))
            fun visible(foreground: Boolean = true) {
                store.markVisibleSenderRead(host, store.state.value.senderThreads().single(), tracker, foreground)
            }
            visible()
            // A frame showing the optimistic change can arrive well before the failure.
            assertFalse(store.state.value.senderThreads().single().latest.unread)
            visible()
            testScheduler.runCurrent()
            assertTrue(store.state.value.senderThreads().single().latest.unread)
            visible()
            testScheduler.runCurrent()
            assertEquals(1, channel.recorded.count { it.method == "agentInbox.markRead" })
            visible(false)
            visible()
            testScheduler.runCurrent()
            assertEquals(2, channel.recorded.count { it.method == "agentInbox.markRead" })
            host.loadOfflineDemoLists(CachedLists(savedAt = 0L), lastOnlineAtMs = 0L)
            tracker.reset()
            visible()
            testScheduler.runCurrent()
            assertEquals(2, channel.recorded.count { it.method == "agentInbox.markRead" })
        } finally {
            host.stop()
        }
    }

    @Test
    fun lateListKeepsLiveChangesEvenWhenRemovedMessageWasNotLoadedYet() = runTest {
        val gate = CompletableDeferred<Unit>()
        val host = host(FixtureChannel().handle("agentInbox.list") {
            gate.await()
            response(message("removed"), message("edited"), message("in-list"))
        })
        try {
            val store = AgentInboxStore(this)
            val list = async(start = CoroutineStart.UNDISPATCHED) { store.load(host) }
            val edited = message("edited").copy(title = "Updated on the computer")
            val added = message("new")
            val muted = listOf(edited.effectiveSender)
            store.receive(host.id, AgentInboxChangedPayload(removedId = "removed"))
            store.receive(host.id, AgentInboxChangedPayload(item = edited))
            store.receive(host.id, AgentInboxChangedPayload(allRead = true, muted = muted))
            store.receive(host.id, AgentInboxChangedPayload(item = added))
            gate.complete(Unit)
            list.await()
            val state = store.state.value
            assertNull(state.itemFor(host.id, "removed"))
            assertEquals(edited.copy(unread = false), state.itemFor(host.id, "edited"))
            assertEquals(message("in-list").copy(unread = false), state.itemFor(host.id, "in-list"))
            assertEquals(added, state.itemFor(host.id, "new"))
            assertEquals(muted, state.mutedByHost[host.id])
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun refreshOnEitherSideOfAnOptimisticAnswerKeepsItsReceipt() = runTest {
        for (readFirst in listOf(true, false)) {
            val readGate = CompletableDeferred<Unit>()
            val answerGate = CompletableDeferred<Unit>()
            val open = message("question")
            val done = open.copy(status = AgentInboxStatus.DONE, unread = false, updatedAt = 4_000.0)
            val host = host(FixtureChannel()
                .handle("agentInbox.list") {
                    readGate.await()
                    response(open, message("other"))
                }
                .handle("agentInbox.answer") {
                    answerGate.await()
                    buildJsonObject { put("item", YuyuJson.encodeToJsonElement(done)) }
                })
            try {
                val store = AgentInboxStore(this)
                store.receive(host.id, AgentInboxChangedPayload(item = open))
                fun list() = async(start = CoroutineStart.UNDISPATCHED) { store.load(host) }
                val firstRead = if (readFirst) list() else null
                val answer = async(start = CoroutineStart.UNDISPATCHED) {
                    store.answer(host, open.id, AgentInboxAnswer.Decline, reviewed = open)
                }
                val optimistic = store.state.value.itemFor(host.id, open.id)
                assertEquals(AgentInboxStatus.DONE, optimistic?.status)
                val read = firstRead ?: list()
                readGate.complete(Unit)
                read.await()
                assertSame(optimistic, store.state.value.itemFor(host.id, open.id))
                assertEquals(message("other"), store.state.value.itemFor(host.id, "other"))
                answerGate.complete(Unit)
                assertTrue(answer.await().isSuccess)
                assertEquals(done, store.state.value.itemFor(host.id, open.id))
            } finally {
                readGate.complete(Unit)
                answerGate.complete(Unit)
                host.stop()
            }
        }
    }

    @Test
    fun onlyTheLatestReadOnTheCurrentComputerCanPublish() = runTest {
        for (replaceHost in listOf(false, true)) {
            val gate = CompletableDeferred<Unit>()
            val channel = FixtureChannel().handle("agentInbox.list") {
                gate.await()
                response(message("old"))
            }
            val first = host(channel)
            val current = if (replaceHost) host(FixtureChannel().respond("agentInbox.list", response(message("new")))) else first
            try {
                val store = AgentInboxStore(this)
                val read = async(start = CoroutineStart.UNDISPATCHED) { store.load(first) }
                if (replaceHost) store.removeHost(first.id)
                else channel.respond("agentInbox.list", response(message("new")))
                store.load(current)
                gate.complete(Unit)
                read.await()
                assertEquals(listOf(message("new")), store.state.value.hostItems(first.id))
            } finally {
                gate.complete(Unit)
                first.stop()
                if (current !== first) current.stop()
            }
        }
    }

    @Test
    fun disconnectedComputerCannotPublishTheOldConnectionList() = runTest {
        val gate = CompletableDeferred<Unit>()
        val host = host(FixtureChannel().handle("agentInbox.list") {
            gate.await()
            response(message("old"))
        })
        try {
            val store = AgentInboxStore(this)
            val read = async(start = CoroutineStart.UNDISPATCHED) { store.load(host) }
            host.loadOfflineDemoLists(CachedLists(savedAt = 0L), lastOnlineAtMs = 0L)
            gate.complete(Unit)
            read.await()
            assertFalse(host.id in store.state.value.loadedHosts)
            assertTrue(store.state.value.hostItems(host.id).isEmpty())
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun archivedCrossHostWorkflowTaskHidesRemoteStepInboxMessages() {
        val currentStepMsg = AgentInboxItem(
            id = "m-current",
            sessionId = "s-remote-2",
            kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION,
            title = "Remote step current round",
            unread = true,
        )
        val earlierRoundMsg = AgentInboxItem(
            id = "m-earlier",
            sessionId = "s-remote-1",
            kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION,
            title = "Remote step earlier round",
            unread = true,
        )
        val unrelatedMsg = AgentInboxItem(
            id = "m-other",
            sessionId = "s-local-other",
            kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION,
            title = "Unrelated session",
            unread = true,
        )
        val storeState = AgentInboxStoreState(
            byKey = mapOf(
                "host-b/m-current" to HostedAgentInboxItem("host-b", currentStepMsg),
                "host-b/m-earlier" to HostedAgentInboxItem("host-b", earlierRoundMsg),
                "host-b/m-other" to HostedAgentInboxItem("host-b", unrelatedMsg),
            ),
        )
        val remoteStep = TaskStepSummary(
            id = "build",
            name = "Build",
            state = StepState.DONE,
            hostId = "host-b",
            sessionId = "s-remote-2",
            roundSessions = listOf(
                StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "s-remote-1", hostId = "host-b"),
                StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "s-remote-2", hostId = "host-b"),
            ),
        )
        val activeTask = TaskSummary(
            id = "task-1",
            projectPath = "/work/app",
            title = "Ship",
            workflowId = "wf-1",
            workflowName = "Ship",
            status = TaskStatus.DONE,
            steps = listOf(remoteStep),
            archivedAt = null,
        )
        val archivedTask = activeTask.copy(archivedAt = 9_000.0)
        val workerState = HostUiState(id = "host-b", name = "Worker")

        // 1. Managing host knows task is archived -> both current and earlier remote-step messages are hidden (even under hostFilter).
        val archivedStates = mapOf(
            "host-a" to HostUiState(id = "host-a", name = "Owner", tasks = listOf(archivedTask)),
            "host-b" to workerState,
        )
        assertEquals(
            listOf("m-other"),
            storeState.visibleInboxThreads(archivedStates).map { it.latest.id },
        )
        assertEquals(
            listOf("m-other"),
            storeState.visibleInboxThreads(archivedStates, hostFilter = "host-b").map { it.latest.id },
        )

        // 2. Managing host shows task as unarchived -> messages stay visible.
        val activeStates = mapOf(
            "host-a" to HostUiState(id = "host-a", name = "Owner", tasks = listOf(activeTask)),
            "host-b" to workerState,
        )
        assertEquals(
            setOf("m-current", "m-earlier", "m-other"),
            storeState.visibleInboxThreads(activeStates).map { it.latest.id }.toSet(),
        )

        // 3. Managing host is not connected / unknown (absent or empty tasks) -> treated as unarchived.
        val unknownOwnerStates = mapOf("host-b" to workerState)
        assertEquals(
            setOf("m-current", "m-earlier", "m-other"),
            storeState.visibleInboxThreads(unknownOwnerStates).map { it.latest.id }.toSet(),
        )
        val offlineEmptyOwnerStates = mapOf(
            "host-a" to HostUiState(id = "host-a", name = "Owner", tasks = emptyList()),
            "host-b" to workerState,
        )
        assertEquals(
            setOf("m-current", "m-earlier", "m-other"),
            storeState.visibleInboxThreads(offlineEmptyOwnerStates).map { it.latest.id }.toSet(),
        )
    }

    private class CountingStepsList(
        private val delegate: List<TaskStepSummary>,
    ) : List<TaskStepSummary> by delegate {
        var iterations = 0
            private set

        override fun iterator(): Iterator<TaskStepSummary> {
            iterations += 1
            return delegate.iterator()
        }
    }

    @Test
    fun visibleInboxThreadsMatchesLinearScanOnLargeDatasetAndScansEachTaskStepsOnce() {
        val hosts = listOf("host-a", "host-b", "host-c")
        val counters = mutableListOf<CountingStepsList>()
        val countedStates = linkedMapOf<String, HostUiState>()
        val oracleTasksByHost = linkedMapOf<String, List<TaskSummary>>()

        for ((hostIdx, hostId) in hosts.withIndex()) {
            val remoteHost = hosts[(hostIdx + 1) % hosts.size]
            val altRemoteHost = hosts[(hostIdx + 2) % hosts.size]
            val countedTasks = mutableListOf<TaskSummary>()
            val plainTasks = mutableListOf<TaskSummary>()
            for (t in 0 until 200) {
                val archived = t % 2 == 0
                val steps = (0 until 8).map { s ->
                    val targetHost = if (s % 2 == 0) remoteHost else altRemoteHost
                    val rounds = (1..3).map { r ->
                        StepRoundSessionRef(
                            roundId = "r$r",
                            n = r,
                            sessionId = "s-$hostIdx-$t-$s-r$r",
                            hostId = if (r == 1) null else targetHost,
                        )
                    }
                    TaskStepSummary(
                        id = "step-$s",
                        name = "Step $s",
                        state = StepState.DONE,
                        hostId = targetHost,
                        sessionId = "s-$hostIdx-$t-$s-r3",
                        roundSessions = rounds,
                    )
                }
                val withCollision = when {
                    hostIdx == 0 && t == 0 -> steps + TaskStepSummary(
                        id = "shared",
                        name = "Shared",
                        state = StepState.DONE,
                        hostId = "host-b",
                        sessionId = "shared-collision",
                    )
                    hostIdx == 2 && t == 1 -> steps + TaskStepSummary(
                        id = "shared",
                        name = "Shared",
                        state = StepState.DONE,
                        hostId = "host-b",
                        sessionId = "shared-collision",
                    )
                    else -> steps
                }
                val counted = CountingStepsList(withCollision)
                counters.add(counted)
                val task = TaskSummary(
                    id = "task-$hostIdx-$t",
                    projectPath = "/work/app",
                    title = "Task $t",
                    workflowId = "wf",
                    workflowName = "Ship",
                    status = TaskStatus.DONE,
                    steps = counted,
                    archivedAt = if (archived) 5_000.0 + t else null,
                )
                countedTasks.add(task)
                plainTasks.add(task.copy(steps = withCollision))
            }
            countedStates[hostId] = HostUiState(id = hostId, name = hostId, tasks = countedTasks)
            oracleTasksByHost[hostId] = plainTasks
        }

        val itemsByKey = linkedMapOf<String, HostedAgentInboxItem>()
        for (i in 0 until 1_000) {
            val hostId = hosts[i % hosts.size]
            val (sessionId, explicitTask) = when (i % 8) {
                0 -> "s-${(i + 1) % 3}-${(i / 3) % 200}-${i % 8}-r3" to null
                1 -> "s-${(i + 2) % 3}-${(i / 5) % 200}-${i % 8}-r1" to null
                2 -> "s-${(i + 1) % 3}-${(i / 7) % 200}-${i % 8}-r2" to "task-${(i + 1) % 3}-${(i / 7) % 200}"
                3 -> "shared-collision" to null
                4 -> "shared-collision" to "task-0-0"
                5 -> "local-session-$i" to "task-${i % 3}-${(i / 3) % 200}"
                else -> "unrelated-$i" to null
            }
            val item = AgentInboxItem(
                id = "m-$i",
                sessionId = sessionId,
                taskId = explicitTask,
                kind = AgentInboxKind.HAND_OFF,
                renderKind = AgentInboxRenderKind.QUESTION,
                title = "Message $i",
                unread = true,
                createdAt = i.toDouble(),
            )
            itemsByKey["$hostId/m-$i"] = HostedAgentInboxItem(hostId, item)
        }
        val storeState = AgentInboxStoreState(byKey = itemsByKey)

        val actualIds = storeState.visibleInboxThreads(countedStates).map { it.latest.id }
        val expectedIds = storeState.senderThreads { scoped ->
            InboxArchiveState.isVisibleInInbox(
                scoped = scoped,
                isSessionArchived = { _, _ -> false },
                isTaskArchived = { h, tid -> oracleTasksByHost[h]?.any { it.id == tid && it.archivedAt != null } == true },
                taskRefForSession = { h, sid, explicit ->
                    InboxArchiveState.resolveTaskRef(oracleTasksByHost, h, sid, explicit)
                },
            )
        }.map { it.latest.id }

        assertEquals(expectedIds, actualIds)
        assertTrue(actualIds.size < 1_000)
        assertEquals(600, counters.size)
        for ((idx, counter) in counters.withIndex()) {
            assertEquals(1, counter.iterations, "Task #$idx steps must be iterated only once")
        }
    }
}
