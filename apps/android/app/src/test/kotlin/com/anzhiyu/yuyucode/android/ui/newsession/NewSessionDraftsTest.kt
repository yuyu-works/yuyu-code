package com.anzhiyu.yuyucode.android.ui.newsession

import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.OpenShareCopies
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.system.AppLockAndPrivacyTest.FakeAppLockPrefs
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.system.BiometricAuthOutcome
import com.anzhiyu.yuyucode.android.system.PromptHost
import com.anzhiyu.yuyucode.android.ui.composer.pickMode
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.NewSessionDraft
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftStore
import com.anzhiyu.yuyucode.kit.model.NewSessionMode
import com.anzhiyu.yuyucode.kit.model.NewSessionPlace
import com.anzhiyu.yuyucode.android.app.PreSignInLocalState
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import java.io.File

class NewSessionDraftsTest {
    @TempDir
    lateinit var folder: File

    /** Keeps copies in memory, by path. */
    private class Storage : NewSessionAttachmentStorage {
        val copies = linkedMapOf<String, ByteArray>()

        override fun readShared(file: SharedFile) = file.name.toByteArray() to "text/plain"
        override fun discardShared(file: SharedFile) = Unit
        override fun createThumbnail(bytes: ByteArray, mimeType: String): String? = null
        override fun readTemp(source: NewSessionPendingAttachment.LocalFile) = copies.getValue(source.path)

        override fun saveTemp(bytes: ByteArray, mimeType: String, name: String) =
            NewSessionPendingAttachment.LocalFile("copy-${copies.size}/$name", mimeType, name).also { copies[it.path] = bytes }

        override fun discardTemp(source: NewSessionPendingAttachment.LocalFile) {
            copies.remove(source.path)
        }
    }

    private val storage = Storage()
    private val app = NewSessionPlace("mac", "/app")

    private fun TestScope.drafts() = UnconfinedTestDispatcher(testScheduler).let { dispatcher ->
        NewSessionDrafts(
            store = NewSessionDraftStore(folder, delayMillis = 60_000L),
            storage = storage,
            scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
            ioDispatcher = dispatcher,
        )
    }

    private fun NewSessionDrafts.type(
        id: String,
        text: String,
        target: NewSessionTarget = NewSessionTarget(),
        place: NewSessionPlace? = app,
        adding: Boolean = false,
        documents: List<NewSessionDraftDocument> = emptyList(),
    ) = keep(id, target, text, emptyList(), documents, place, adding)

    private fun picture(name: String): suspend () -> Triple<ByteArray, String, String> =
        { Triple(byteArrayOf(1), "image/png", name) }

    @Test
    @DisplayName("keep new-session drafts per account")
    fun keepNewSessionDraftsPerAccount1() = runTest {
        checkReceipt(edited = false)
    }

    @Test
    @DisplayName("keep new-session drafts per account")
    fun keepNewSessionDraftsPerAccount2() = runTest {
        checkReceipt(edited = true)
    }

    private suspend fun TestScope.checkReceipt(edited: Boolean) {
        val hosts = KnownHostStore(File(folder, "hosts.json"))
        val current = drafts()
        fun select(id: String) {
            val status = AccountStatus.SignedIn(SignedInAccount(AccountProfile(id, ""), "none"))
            current.selectAccount(PreSignInLocalState.evaluateAccountTransition(status, current.accountId), hosts)
        }
        val target = NewSessionTarget()
        select("a")
        val first = current.open(null, target).draft.id
        val attachments = current.attachments(first)
        attachments.addPickedBatch(listOf(picture("one.png")))
        val submitted = requireNotNull(current.submission(first) { current.type(first, "first") })
        select("b")
        val second = current.open(null, target).draft.id
        current.type(second, "second")
        current.attachments(second).addPickedBatch(listOf(picture("two.png")))
        if (edited) current.type(first, "continued")
        var cleared = false
        current.sent(first, submitted) { cleared = true }
        assertFalse(cleared)
        assertEquals("second", current.open(second, target).draft.text)
        assertEquals("two.png", current.attachments(second).state.value.items.single().preview.name)
        assertEquals(!edited, attachments.state.value.isEmpty)
        current.store.flushNow()
        val cold = drafts().store
        assertEquals("second", cold.read(second, "b")?.text)
        if (edited) {
            assertEquals("continued", cold.read(first, "a")?.text)
            assertEquals("one.png", cold.read(first, "a")?.files?.single()?.attachment?.name)
        } else {
            assertNull(cold.read(first, "a"))
        }
    }

    @Test
    fun `New-session drafts are kept separately for each account`() = runTest {
        val hosts = KnownHostStore(File(folder, "hosts.json"))
        val paired = KnownHost("Mac", ByteArray(32) { 1 }, accountId = "a")
        hosts.save(paired)
        val target = NewSessionTarget()
        fun signedIn(id: String) = AccountStatus.SignedIn(SignedInAccount(AccountProfile(id, ""), "none"))
        fun NewSessionDrafts.select(status: AccountStatus) =
            selectAccount(PreSignInLocalState.evaluateAccountTransition(status, accountId), hosts)

        val original = drafts()
        original.type("legacy", "older", place = NewSessionPlace(paired.id))
        original.store.flushNow()
        val current = drafts()
        assertEquals("older", current.open(null, target).draft.text)
        current.select(signedIn("b"))
        assertFalse(current.open("legacy", target).restored)
        current.select(AccountStatus.SignedOut(reason = SignedOutReason.EXPIRED))
        val local = current.open(null, target).draft.id
        current.beforeAccountChange { current.type(local, "local") }
        current.select(signedIn("a"))
        assertEquals("local", current.open(null, target).draft.text)
        assertEquals("older", current.open(null, NewSessionTarget(paired.id)).draft.text)
        val first = current.open(null, target).draft.id
        val ready = CompletableDeferred<Unit>()
        val images = current.attachments(first)
        images.addPickedBatch(listOf(picture("one.png")))
        images.addPickedBatch(listOf(suspend { ready.await(); picture("two.png")() }))
        current.select(AccountStatus.SigningIn)
        assertEquals(first, current.open(null, target).draft.id)
        val sent = current.submission(first) { current.type(first, "first") }
        current.select(signedIn("b"))
        val second = current.open(first, target).draft
        assertNotEquals(first, second.id)
        assertTrue(second.isEmpty)
        assertTrue(current.attachments(first).state.value.isEmpty)
        current.type(second.id, "second")
        current.attachments(second.id).addPickedBatch(listOf(picture("three.png")))
        ready.complete(Unit)
        current.type(first, "first edit")
        var cleared = false
        current.sent(first, sent) { cleared = true }
        assertFalse(cleared)
        assertEquals("second", current.open(null, target).draft.text)
        current.sent(second.id)
        assertFalse(current.open(null, target).restored)
        current.store.flushNow()

        val cold = drafts()
        cold.select(signedIn("b"))
        assertFalse(cold.open(first, target).restored)
        cold.select(signedIn("a"))
        val saved = cold.open(null, target).draft
        assertEquals("first edit", saved.text)
        assertEquals(listOf("one.png", "two.png"), saved.files.map { it.attachment.name })
        assertEquals(2, cold.attachments(first).state.value.items.count { storage.readTemp(it.source).isNotEmpty() })
        assertEquals("older", cold.open(null, NewSessionTarget(paired.id)).draft.text)
    }

    @Test
    fun `text and pictures are there when the page or the app opens again`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        drafts.type(id, "Fix the crash")
        drafts.attachments(id).addPickedBatch(listOf(picture("a.png")))

        val again = drafts.open(null, NewSessionTarget())
        assertTrue(again.restored)
        assertEquals("Fix the crash", again.draft.text)
        assertEquals(app, again.draft.place)

        drafts.store.flushNow()
        val restarted = drafts()
        assertEquals(id, restarted.open(null, NewSessionTarget()).draft.id)
        val restored = restarted.attachments(id).state.value.items.single()
        assertEquals("a.png", restored.preview.name)
        assertEquals(1, storage.readTemp(restored.source).size)
    }

    @Test
    fun `a picture still being read when the page closes is kept`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        val read = CompletableDeferred<Unit>()
        drafts.type(id, "")
        drafts.attachments(id).addPickedBatch(listOf(suspend { read.await(); picture("slow.png")() }))
        assertNull(drafts.store.latest())
        read.complete(Unit)

        val again = drafts.open(null, NewSessionTarget(hostId = "mac", projectPath = "/app")).draft
        assertEquals(id, again.id)
        assertEquals(listOf("slow.png"), again.files.map { it.attachment.name })
    }

    @Test
    fun `a removed picture and a sent draft are not kept`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        val attachments = drafts.attachments(id)
        attachments.addPickedBatch(listOf(picture("a.png"), picture("b.png")))
        attachments.remove(attachments.state.value.items.first().id)
        assertEquals(listOf("b.png"), drafts.store.read(id)?.files?.map { it.attachment.name })

        drafts.type(id, "Send this")
        drafts.sent(id)
        assertNull(drafts.store.latest())
        assertTrue(attachments.state.value.isEmpty)
        assertFalse("copy-1/b.png" in storage.copies)
    }

    @Test
    fun `a direct voice send snapshots the inserted words before the draft effect runs`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        val submitted = drafts.submission(id) { drafts.type(id, "Voice text") }
        assertEquals("Voice text", submitted?.text)
        // The next frame saves the same text while the computer is still answering.
        drafts.type(id, "Voice text")
        var cleared = false
        drafts.sent(id, submitted) { cleared = true }
        assertTrue(cleared)
        drafts.store.flushNow()
        assertNull(drafts().store.latest())
    }

    @Test
    fun `a voice send receipt leaves the next edit in place`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        drafts.type(id, "Prefix")
        val submitted = drafts.submission(id) { drafts.type(id, "Prefix voice") }
        assertEquals("Prefix voice", submitted?.text)
        drafts.type(id, "Next thought")
        drafts.sent(id, submitted) { error("Cleared a later edit") }
        drafts.store.flushNow()
        assertEquals("Next thought", drafts().store.latest()?.text)
    }

    @Test
    fun `a late receipt cannot clear edits made while uploading`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        drafts.type(id, "First")
        val submitted = drafts.store.read(id)
        drafts.type(id, "Second")
        drafts.attachments(id).addPickedBatch(listOf(picture("later.png")))
        drafts.sent(id, submitted) { error("Cleared the replacement draft") }
        assertEquals("Second", drafts.store.read(id)?.text)
        assertEquals("later.png", drafts.attachments(id).state.value.items.single().preview.name)
        assertTrue(storage.copies.isNotEmpty())
    }

    private val codex = AgentStatus(id = "codex", name = "Codex", state = "ready", isDefault = true)
    private val other = AgentStatus(id = "other", name = "Other", state = "ready", isDefault = true)
    private val mac = HostUiState("mac", "Mac", agents = listOf(codex, other), settingsReadFinished = true)
    private val readOnly = ConfigValue.Text("read-only")

    private fun modes(vararg values: String) = listOf(
        ConfigOption(
            id = "mode", name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
            value = ConfigValue.Text("write"), choices = values.map { ConfigOption.Choice(it, it) },
        ),
    )

    private fun page(draft: NewSessionDraft, agent: AgentStatus = codex) = NewSessionFormState(
        draft.place?.hostId ?: "mac", draft.place?.projectPath, false, agent.id, SessionAccountChoice(agent),
        draft.text, draft.pluginMentions, draft.documents, draft.mode,
    )

    private fun NewSessionDrafts.leave(id: String, form: NewSessionFormState, visible: Set<String>, saved: Set<String>) =
        keep(
            id, NewSessionTarget(), form.draftFieldValue.text, emptyList(), emptyList(),
            form.draftPlace(visible, saved), adding = false, mode = form.draftMode(),
        )

    @Test
    fun `a permission picked by hand comes back with its draft until it is sent`() = runTest {
        val drafts = drafts()
        val id = drafts.open(null, NewSessionTarget()).draft.id
        val form = page(NewSessionDraft(id, app, "Look at this"))
        drafts.leave(id, form, setOf("mac"), setOf("mac"))
        assertNull(drafts.store.read(id)?.mode)
        assertTrue(form.selectMode(mac, codex, "mode", readOnly))
        drafts.leave(id, form, setOf("mac"), setOf("mac"))
        drafts.store.flushNow()

        val restarted = drafts()
        val kept = restarted.open(null, NewSessionTarget()).draft
        val again = page(kept)
        // The computer has not said yet what it offers, and leaving now must not lose the choice.
        assertNull(again.restoreMode(mac, emptyList(), settled = false))
        assertNull(again.restoreMode(mac, modes("write"), settled = false))
        assertEquals(kept.mode, again.draftMode())
        assertEquals("mode" to readOnly, again.restoreMode(mac, modes("write", "read-only"), settled = true))
        assertEquals("mode" to readOnly, again.manualMode)

        restarted.sent(id)
        assertNull(restarted.store.read(id)?.mode)
    }

    @Test
    fun `a permission does not come back on another agent`() = runTest {
        val drafts = drafts()
        val form = page(NewSessionDraft("d", app, "Look at this"))
        assertTrue(form.selectMode(mac, codex, "mode", readOnly))
        drafts.leave("d", form, setOf("mac"), setOf("mac"))
        val kept = requireNotNull(drafts.store.read("d"))
        assertEquals("codex", kept.mode?.agentId)
        for (reopened in listOf(page(kept, other), page(kept).apply { selectAgent(other) })) {
            assertNull(reopened.restoreMode(mac, modes("write", "read-only"), settled = true))
            assertNull(reopened.manualMode)
            assertNull(reopened.draftMode())
        }
    }

    @Test
    fun `a draft's permission that is gone has to be picked again`() {
        val draft = NewSessionDraft("d", app, "Look at this", mode = NewSessionMode("mac", "codex", "mode", readOnly))
        val form = page(draft)
        val left = modes("write")
        assertNull(form.restoreMode(mac, left, settled = true))
        assertTrue(form.modeNeedsChoice(left.single()))
        // Leaving now keeps the question for the next time.
        assertEquals(draft.mode, form.draftMode())
        assertTrue(form.selectMode(mac, codex, "mode", ConfigValue.Text("write")))
        assertFalse(form.modeNeedsChoice(left.single()))

        val none = page(draft)
        assertNull(none.restoreMode(mac, listOf(left.single().copy(category = ConfigOption.Category.MODEL)), settled = true))
        assertNull(none.manualMode)
        assertEquals(draft.mode, none.draftMode())
    }

    @Test
    fun `a draft's full access is picked again by hand while it is verified`() {
        val full = ConfigValue.Text("danger-full-access")
        val draft = NewSessionDraft("d", app, "Look at this", mode = NewSessionMode("mac", "codex", "mode", full))
        val offered = modes("write", "read-only", "danger-full-access")
        val asked = page(draft)
        assertNull(asked.restoreMode(mac, offered, settled = true, verified = true))
        assertTrue(asked.modeNeedsChoice(offered.single()))
        assertTrue(asked.selectMode(mac, codex, "mode", full))
        assertFalse(asked.modeNeedsChoice(offered.single()))

        assertEquals("mode" to full, page(draft).restoreMode(mac, offered, settled = true, verified = false))
        val lower = page(draft.copy(mode = draft.mode?.copy(value = readOnly)))
        assertEquals("mode" to readOnly, lower.restoreMode(mac, offered, settled = true, verified = true))
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `repicking full access verifies even when the computer defaults to full access`() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        Dispatchers.setMain(dispatcher)
        try {
            val full = ConfigValue.Text("danger-full-access")
            val write = ConfigValue.Text("write")
            val fullChoice = ConfigOption.Choice("danger-full-access", "Full access")
            val writeChoice = ConfigOption.Choice("write", "Write")
            val option = ConfigOption(
                id = "mode", name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
                value = full, choices = listOf(fullChoice, writeChoice),
            )
            var prompts = 0
            var outcome: BiometricAuthOutcome = BiometricAuthOutcome.Cancelled
            val promptHost = object : PromptHost {
                override val activity: FragmentActivity? = null
                override fun isAlive(): Boolean = true
                override fun observeDestroy(onDestroy: () -> Unit): () -> Unit = {}
            }
            val lock = AppLockController(
                prefs = FakeAppLockPrefs(mutableMapOf(AppLockController.KEY_CONFIRM_FULL_ACCESS to true)),
                authenticateOutcome = { _, _, _, onResult ->
                    prompts += 1
                    onResult(outcome)
                },
                resolvePromptHost = { promptHost },
            )
            val scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher)
            val draft = NewSessionDraft("d", app, "Look at this", mode = NewSessionMode("mac", "codex", "mode", full))

            val form = page(draft)
            assertNull(form.restoreMode(mac, listOf(option), settled = true, verified = lock.confirmFullAccess.value))
            assertTrue(form.modeNeedsChoice(option))

            scope.pickMode(lock, codex.id, fullChoice, form.confirmedModeValue(option)) {
                form.selectMode(mac, codex, option.id, full)
            }
            assertEquals(1, prompts)
            assertTrue(form.modeNeedsChoice(option))

            outcome = BiometricAuthOutcome.Confirmed
            scope.pickMode(lock, codex.id, fullChoice, form.confirmedModeValue(option)) {
                form.selectMode(mac, codex, option.id, full)
            }
            assertEquals(2, prompts)
            assertFalse(form.modeNeedsChoice(option))
            assertEquals("mode" to full, form.manualMode)

            val otherForm = page(draft)
            assertNull(otherForm.restoreMode(mac, listOf(option), settled = true, verified = lock.confirmFullAccess.value))
            assertTrue(otherForm.modeNeedsChoice(option))
            scope.pickMode(lock, codex.id, writeChoice, otherForm.confirmedModeValue(option)) {
                otherForm.selectMode(mac, codex, option.id, write)
            }
            assertEquals(2, prompts)
            assertFalse(otherForm.modeNeedsChoice(option))
            assertEquals("mode" to write, otherForm.manualMode)
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test
    fun `sending before restoring a draft permission keeps blocking until picked by hand`() {
        val full = ConfigValue.Text("danger-full-access")
        val fullChoice = ConfigOption.Choice("danger-full-access", "Full access")
        val fullOnly = ConfigOption(
            id = "mode", name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
            value = full, choices = listOf(fullChoice),
        )
        val pills = resolveNewSessionComposerPills(listOf(fullOnly), codex.id, codex.name)
        val draft = NewSessionDraft("d", app, "Look at this", mode = NewSessionMode("mac", "codex", "mode", readOnly))
        val form = page(draft)

        // Sent before restoreMode ran: keptMode turns into a lapsed manual choice so repeat sends stay blocked.
        form.showUnavailableMode(pills)
        assertTrue(form.modeLapsed)
        assertTrue(form.modeNeedsChoice(fullOnly))
        assertNull(form.confirmedModeValue(fullOnly))
        assertEquals(draft.mode, form.draftMode())

        form.showUnavailableMode(pills)
        assertTrue(form.modeLapsed)
        assertTrue(form.modeNeedsChoice(fullOnly))
        assertNull(form.confirmedModeValue(fullOnly))

        assertTrue(form.selectMode(mac, codex, "mode", full))
        assertFalse(form.modeLapsed)
        assertFalse(form.modeNeedsChoice(fullOnly))
        assertEquals("danger-full-access", form.confirmedModeValue(fullOnly))

        // Unrestored full access is detected until cleared or picked.
        val fullDraft = page(draft.copy(mode = NewSessionMode("mac", "codex", "mode", full)))
        assertTrue(fullDraft.keptFullAccess(listOf(fullOnly)))
        assertFalse(page(draft).keptFullAccess(listOf(fullOnly)))
        fullDraft.showUnavailableMode(pills)
        assertFalse(fullDraft.keptFullAccess(listOf(fullOnly)))
        assertTrue(fullDraft.modeNeedsChoice(fullOnly))
        assertNull(fullDraft.confirmedModeValue(fullOnly))

        // When the computer offers no permission option at all, the warning only fires once.
        val noModePills = resolveNewSessionComposerPills(emptyList(), codex.id, codex.name)
        val noModeForm = page(draft)
        noModeForm.showUnavailableMode(noModePills)
        assertFalse(noModeForm.modeLapsed)
        assertNull(noModeForm.manualMode)
        assertNull(noModeForm.draftMode())
    }

    @Test
    fun `a picked permission the computer no longer offers has to be picked again`() {
        val form = page(NewSessionDraft("d", app, "Look at this"))
        val offered = modes("write", "read-only").single()
        val left = modes("write").single()
        assertFalse(form.modeNeedsChoice(left))
        assertTrue(form.selectMode(mac, codex, "mode", readOnly))
        assertFalse(form.modeNeedsChoice(offered))
        assertTrue(form.modeNeedsChoice(left))
        assertTrue(form.selectMode(mac, codex, "mode", ConfigValue.Text("write")))
        assertFalse(form.modeNeedsChoice(left))
    }

    @Test
    fun `a draft stays with a computer that is out of sight`() = runTest {
        val drafts = drafts()
        val form = page(NewSessionDraft("d", app, "From a share"))
        drafts.leave("d", form, visible = setOf("linux"), saved = setOf("mac", "linux"))
        assertFalse(drafts.open(null, NewSessionTarget(hostId = "linux")).restored)
        assertEquals("d", drafts.open(null, NewSessionTarget(hostId = "mac")).draft.id)
        // Removing it lets the draft go to whichever computer is picked next.
        drafts.store.removeHost("mac")
        drafts.leave("d", form, visible = setOf("linux"), saved = setOf("linux"))
        assertEquals("d", drafts.open(null, NewSessionTarget(hostId = "linux")).draft.id)
    }

    @Test
    fun `another project starts empty`() = runTest {
        val drafts = drafts()
        drafts.type(drafts.open(null, NewSessionTarget()).draft.id, "For the app")
        val other = drafts.open(null, NewSessionTarget(hostId = "mac", projectPath = "/site"))
        assertFalse(other.restored)
        assertEquals("", other.draft.text)
        drafts.type(other.draft.id, "For the site", place = NewSessionPlace("mac", "/site"))
        assertEquals("For the app", drafts.open(null, NewSessionTarget("mac", "/app")).draft.text)
    }

    @Test
    fun `documents a page was opened with stay with its text`() = runTest {
        val drafts = drafts()
        drafts.type(drafts.open(null, NewSessionTarget()).draft.id, "Half written")
        val made = listOf(NewSessionDraftDocument("art-1", "Plan"), NewSessionDraftDocument("art-2", "Notes"))
        val offer = NewSessionTarget(hostId = "mac", projectPath = "/app", draft = "Go on from these", carried = made)
        val id = drafts.open(null, offer).draft.let { opened ->
            assertEquals(made, opened.documents)
            opened.id
        }
        drafts.type(id, "Go on from these", offer, documents = made)
        assertEquals("Half written", drafts.store.latest()?.text)

        drafts.type(id, "Go on from these", offer, documents = made.take(1))
        assertEquals(made.take(1), drafts.open(id, offer).draft.documents)
    }

    @Test
    fun `offered text is kept once it is used`() = runTest {
        val drafts = drafts()
        val offer = NewSessionTarget(hostId = "mac", draft = "Set up the plugin")
        val id = drafts.open(null, offer).draft.id
        drafts.type(id, "Set up the plugin", offer)
        assertNull(drafts.store.latest())
        assertEquals("Set up the plugin", drafts.open(id, offer).draft.text)

        drafts.type(id, "Set up the plugin", offer, adding = true)
        assertEquals("Set up the plugin", drafts.store.latest()?.text)

        val share = NewSessionTarget(hostId = "mac", draft = "My note", draftIsTyped = true)
        val shared = drafts.open(null, share).draft.id
        assertNotEquals(id, shared)
        drafts.type(shared, "My note", share)
        assertEquals("My note", drafts.store.latest()?.text)
    }

    @Test
    fun `a page shown again has its own draft, and stays empty once sent`() = runTest {
        val drafts = drafts()
        val share = NewSessionTarget(draft = "Note", draftIsTyped = true, sharedFiles = listOf(SharedFile("/s/a.txt", "a.txt")))
        val opened = drafts.open(null, share)
        drafts.attachments(opened.draft.id).importSharedFiles(share.sharedFiles)
        drafts.type(opened.draft.id, "Note, more", share)
        val back = drafts.open(opened.draft.id, share)
        assertTrue(back.restored)
        assertEquals("Note, more", back.draft.text)
        assertEquals(1, back.draft.files.size)

        drafts.sent(opened.draft.id)
        assertTrue(drafts.open(opened.draft.id, share).draft.isEmpty)
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `a queued import outlives its route and releases the source after staging`() = runTest {
        val shares = OpenShareCopies()
        val file = File(folder, "source").apply { writeText("shared bytes") }
        val target = NewSessionTarget(sharedFiles = listOf(SharedFile(file.path, file.name)))
        val reader = object : NewSessionAttachmentStorage by storage {
            override val sharedCopies = shares
            override fun readShared(file: SharedFile) = File(file.path).readBytes() to "text/plain"
        }
        val drafts = NewSessionDrafts(
            NewSessionDraftStore(File(folder, "new")), reader,
            CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler)),
            StandardTestDispatcher(testScheduler),
        )
        val ordinary = DraftStore(File(folder, "ordinary"))
        fun isProtected() = requireNotNull(
            shares.protectedPaths(drafts.store, ordinary, MutableStateFlow(emptyList()), MutableStateFlow(null)),
        ).contains(file.path)
        val peer = target.copy(draft = "Another draft")
        val stack = mapOf(AppSection.Sessions to listOf(AppRoute.NewSession(target)))
        val both = stack + (AppSection.Artifacts to listOf(AppRoute.NewSession(peer)))
        shares.updateRoutes(both)
        assertTrue(isProtected())
        val id = drafts.open(null, target).draft.id
        val controller = drafts.attachments(id)
        controller.importSharedFiles(target.sharedFiles)
        controller.importSharedFiles(target.sharedFiles)
        shares.updateRoutes(both)
        assertEquals(1, controller.state.value.processing)
        shares.updateRoutes(stack)
        assertTrue(isProtected())
        shares.updateRoutes(emptyMap())
        assertTrue(isProtected())
        testScheduler.runCurrent()
        assertEquals("shared bytes", storage.copies.values.single().decodeToString())
        assertEquals(1, drafts.store.read(id)?.files?.size)
        assertFalse(isProtected())
        shares.updateRoutes(both)
        assertTrue(isProtected())
        assertTrue(drafts.open(id, target).restored)
        assertTrue(isProtected())
        shares.updateRoutes(stack)
        assertFalse(isProtected())
        shares.updateRoutes(emptyMap())
        shares.updateRoutes(stack)
        assertTrue(isProtected())
        shares.updateRoutes(emptyMap())
        assertFalse(isProtected())
    }
}
