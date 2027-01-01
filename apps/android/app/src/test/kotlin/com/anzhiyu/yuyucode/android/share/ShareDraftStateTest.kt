package com.anzhiyu.yuyucode.android.share

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.w3c.dom.Element
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.ShareLogin
import com.anzhiyu.yuyucode.android.ui.newsession.initialAccountChoice
import com.anzhiyu.yuyucode.android.ui.newsession.sessionStartAgent
import com.anzhiyu.yuyucode.kit.model.AgentAccount
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.NoProject
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.Project
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class ShareDraftStateTest {

    private class FakeSavedStateStore : ShareSavedStateStore {
        val map = LinkedHashMap<String, Any>()

        override fun getString(key: String): String? = map[key] as? String
        override fun getInt(key: String): Int? = map[key] as? Int
        override fun getBoolean(key: String): Boolean? = map[key] as? Boolean
        override fun putString(key: String, value: String?) {
            if (value == null) map.remove(key) else map[key] = value
        }

        override fun putInt(key: String, value: Int) {
            map[key] = value
        }

        override fun putBoolean(key: String, value: Boolean) {
            map[key] = value
        }

        override fun remove(key: String) {
            map.remove(key)
        }

        fun totalStringChars(): Int = map.values.filterIsInstance<String>().sumOf { it.length }
    }

    @Test
    fun `form state survives recreation and process death for the same share payload`(@TempDir tempDir: File) {
        val store = FakeSavedStateStore()
        val spill = ShareNoteSpillStore(File(tempDir, "spill"))
        val persistence = ShareDraftPersistence(store, spill)
        val payload = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Article",
            text = "https://example.com/post",
            uriStrings = emptyList(),
        )

        val initial = persistence.restoreOrInitialize(payload)
        assertFalse(initial.restoredFromSavedState)
        assertEquals("", initial.form.note) // Link preview starts with empty note

        val edited = ShareFormState(
            targetMode = 1,
            selectedSession = SessionRef("host-2", "sess-9"),
            selectedHostId = "host-2",
            selectedProjectPath = "/work/app",
            projectUserSelected = true,
            selectedAgentId = "codex",
            agentUserSelected = true,
            note = "Please summarize this article",
        )
        persistence.saveSync(initial.draftId, payload.signature(), edited)

        // Simulate process death with a brand-new persistence instance reading the same saved state.
        val restored = ShareDraftPersistence(store, spill).restoreOrInitialize(payload)
        assertTrue(restored.restoredFromSavedState)
        assertEquals(initial.draftId, restored.draftId)
        assertEquals(edited, restored.form)
    }

    @Test
    fun `explicitly clearing initial shared text preserves empty note across recreation`(@TempDir tempDir: File) {
        val store = FakeSavedStateStore()
        val spill = ShareNoteSpillStore(File(tempDir, "spill"))
        val persistence = ShareDraftPersistence(store, spill)
        val payload = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "",
            text = "Original shared snippet",
            uriStrings = emptyList(),
        )

        val initial = persistence.restoreOrInitialize(payload)
        assertEquals("Original shared snippet", initial.form.note)

        persistence.saveSync(initial.draftId, payload.signature(), initial.form.copy(note = ""))

        val restored = ShareDraftPersistence(store, spill).restoreOrInitialize(payload)
        assertTrue(restored.restoredFromSavedState)
        assertEquals("", restored.form.note)
    }

    @Test
    fun `receiving a new share on the same activity resets note and selections and cleans old spill`(@TempDir tempDir: File) {
        val store = FakeSavedStateStore()
        val spillDir = File(tempDir, "spill")
        val spill = ShareNoteSpillStore(spillDir)
        val persistence = ShareDraftPersistence(store, spill, maxInlineNoteChars = 64)

        val firstPayload = ShareIncomingPayload("android.intent.action.SEND", "", "First text", emptyList())
        val first = persistence.restoreOrInitialize(firstPayload)
        val longFirstNote = "A".repeat(200)
        persistence.saveSync(
            first.draftId,
            firstPayload.signature(),
            ShareFormState(
                targetMode = 1,
                selectedSession = SessionRef("host-1", "sess-1"),
                selectedHostId = "host-1",
                note = longFirstNote,
            ),
        )
        assertTrue(spillDir.listFiles().orEmpty().isNotEmpty())

        // Same Activity receives a new share (even if it has the same text or different text).
        val secondPayload = ShareIncomingPayload("android.intent.action.SEND", "", "Second text", emptyList())
        val second = persistence.resetForNewShare(first.draftId, secondPayload)
        assertFalse(second.restoredFromSavedState)
        assertEquals(0, second.form.targetMode)
        assertNull(second.form.selectedSession)
        assertNull(second.form.selectedHostId)
        assertEquals("Second text", second.form.note)
        assertNull(spill.read(first.draftId), "Previous share's spilled note must be deleted")

        // Also if saved state belongs to a different payload on process restore, it resets cleanly.
        val thirdPayload = ShareIncomingPayload("android.intent.action.SEND", "", "Third text", emptyList())
        val third = ShareDraftPersistence(store, spill, maxInlineNoteChars = 64).restoreOrInitialize(thirdPayload)
        assertFalse(third.restoredFromSavedState)
        assertEquals("Third text", third.form.note)
    }

    @Test
    fun `oversized notes spill to private disk storage so Binder saved state stays small and restores intact`(@TempDir tempDir: File) {
        val store = FakeSavedStateStore()
        val spillDir = File(tempDir, "spill")
        val spill = ShareNoteSpillStore(spillDir)
        val persistence = ShareDraftPersistence(store, spill)

        val payload = ShareIncomingPayload("android.intent.action.SEND", "", "short", emptyList())
        val initial = persistence.restoreOrInitialize(payload)

        val hugeNote = buildString(120_000) {
            repeat(12_000) { append("0123456789") }
        }
        val needsSpill = persistence.saveMetadataAndInlineState(
            draftId = initial.draftId,
            payloadSignature = payload.signature(),
            form = initial.form.copy(note = hugeNote, targetMode = 1, selectedHostId = "host-1"),
        )
        assertTrue(needsSpill)
        assertNull(store.getString(ShareDraftPersistence.KEY_NOTE_INLINE))
        assertTrue(
            store.totalStringChars() < 1024,
            "SavedStateStore must remain tiny for oversized notes, got ${store.totalStringChars()} chars",
        )

        persistence.saveSync(
            draftId = initial.draftId,
            payloadSignature = payload.signature(),
            form = initial.form.copy(note = hugeNote, targetMode = 1, selectedHostId = "host-1"),
        )

        val restored = ShareDraftPersistence(store, spill).restoreOrInitialize(payload)
        assertTrue(restored.restoredFromSavedState)
        assertEquals(hugeNote, restored.form.note)
        assertEquals(1, restored.form.targetMode)
        assertEquals("host-1", restored.form.selectedHostId)

        // Shrinking the note back below the threshold moves it inline and removes the spill file.
        persistence.saveSync(
            draftId = restored.draftId,
            payloadSignature = payload.signature(),
            form = restored.form.copy(note = "short again"),
        )
        assertEquals("short again", store.getString(ShareDraftPersistence.KEY_NOTE_INLINE))
        assertNull(store.getString(ShareDraftPersistence.KEY_NOTE_SPILL_ID))
        assertNull(spill.read(restored.draftId))
    }

    @Test
    fun `an old inline deletion cannot erase a newer long note across recreation`(@TempDir tempDir: File) {
        val store = FakeSavedStateStore()
        val spill = ShareNoteSpillStore(tempDir)
        val persistence = ShareDraftPersistence(store, spill)
        val payload = ShareIncomingPayload("android.intent.action.SEND", "", "original", emptyList())
        val draft = persistence.restoreOrInitialize(payload)
        fun edit(text: String) = persistence.prepareSave(
            draft.draftId, payload.signature(), draft.form.copy(note = text),
        )
        val length = ShareNoteSpillStore.MAX_INLINE_NOTE_CHARS + 1
        val old = "a".repeat(length)
        val latest = "b".repeat(length)
        edit(old).invoke()
        assertEquals(old, spill.read(draft.draftId))
        val delete = edit("short")
        assertEquals("short", store.getString(ShareDraftPersistence.KEY_NOTE_INLINE))
        val write = edit(latest)
        write()
        assertEquals(latest, spill.read(draft.draftId))
        delete()
        persistence.flushPendingSpillSync()

        val recreated = FakeSavedStateStore().apply { map.putAll(store.map) }
        val restored = ShareDraftPersistence(recreated, ShareNoteSpillStore(tempDir)).restoreOrInitialize(payload)
        assertTrue(restored.restoredFromSavedState)
        assertEquals(latest, restored.form.note)
        assertNull(store.getString(ShareDraftPersistence.KEY_NOTE_INLINE))

        val lateWrite = edit(old)
        edit("short again").invoke()
        lateWrite()
        assertNull(spill.read(draft.draftId))
        assertEquals("short again", store.getString(ShareDraftPersistence.KEY_NOTE_INLINE))

        val queuedDelete = edit("inline")
        val queuedWrite = edit(latest)
        persistence.flushPendingSpillSync()
        assertEquals(latest, spill.read(draft.draftId))
        queuedDelete()
        queuedWrite()
        assertEquals(latest, spill.read(draft.draftId))
    }

    @Test
    fun `incoming share preserves EXTRA_SUBJECT for text, subject-only, file, and link shares without duplicating`(@TempDir tempDir: File) {
        val textWithSubject = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Release Notes",
            text = "Here are the highlights from v2.",
            uriStrings = emptyList(),
        )
        assertNull(textWithSubject.linkPreview)
        assertEquals("Release Notes\nHere are the highlights from v2.", textWithSubject.defaultNote)
        assertEquals(
            "Release Notes\nHere are the highlights from v2.",
            buildSharedDraftText(textWithSubject.defaultNote, textWithSubject.linkPreview),
        )

        val duplicateInBody = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Release Notes",
            text = "Release Notes\nHere are the highlights from v2.",
            uriStrings = emptyList(),
        )
        assertEquals("Release Notes\nHere are the highlights from v2.", duplicateInBody.defaultNote)

        val subjectOnly = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Quarterly roadmap",
            text = "   ",
            uriStrings = emptyList(),
        )
        assertNull(subjectOnly.linkPreview)
        assertEquals("Quarterly roadmap", subjectOnly.defaultNote)
        assertEquals(
            "Quarterly roadmap",
            buildSharedDraftText(subjectOnly.defaultNote, subjectOnly.linkPreview),
        )

        val subjectWithFiles = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Crash logs",
            text = "",
            uriStrings = listOf("content://example/logs.txt"),
        )
        assertEquals("Crash logs", subjectWithFiles.defaultNote)

        val linkWithSubject = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Why streaks break at midnight",
            text = "https://blog.example.com/streaks-midnight/",
            uriStrings = emptyList(),
        )
        assertEquals("", linkWithSubject.defaultNote)
        assertEquals(
            "Why streaks break at midnight\nhttps://blog.example.com/streaks-midnight/",
            buildSharedDraftText(linkWithSubject.defaultNote, linkWithSubject.linkPreview),
        )

        // Short uppercase subject is not falsely treated as contained in lowercase URL substrings.
        val shortSubjectLink = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "AI",
            text = "https://example.com/email",
            uriStrings = emptyList(),
        )
        assertEquals(
            "AI\nhttps://example.com/email",
            buildSharedDraftText(shortSubjectLink.defaultNote, shortSubjectLink.linkPreview),
        )

        // CRLF normalization, whole-string case-insensitive dedup, and leading newline/indentation handling.
        assertEquals(
            "Title\nSub\nBody",
            combineSharedSubjectAndText("Title\r\nSub", "Title\nSub\nBody"),
        )
        assertEquals("hello world", combineSharedSubjectAndText("Hello World", "hello world"))
        assertEquals("Title\nBody", combineSharedSubjectAndText("Title", "\n\nBody"))
        assertEquals("Snippet\n    val x = 1", combineSharedSubjectAndText("Snippet", "    val x = 1"))

        // Large subject + text follows existing inline/spill limits in ShareDraftPersistence.
        val store = FakeSavedStateStore()
        val spill = ShareNoteSpillStore(File(tempDir, "spill-subject"))
        val persistence = ShareDraftPersistence(store, spill, maxInlineNoteChars = 64)
        val longPayload = ShareIncomingPayload(
            action = "android.intent.action.SEND",
            subject = "Long report title",
            text = "x".repeat(120),
            uriStrings = emptyList(),
        )
        val initial = persistence.restoreOrInitialize(longPayload)
        assertEquals("Long report title\n" + "x".repeat(120), initial.form.note)
        assertNull(store.getString(ShareDraftPersistence.KEY_NOTE_INLINE))
        val restored = ShareDraftPersistence(store, spill, maxInlineNoteChars = 64).restoreOrInitialize(longPayload)
        assertTrue(restored.restoredFromSavedState)
        assertEquals(initial.form.note, restored.form.note)
    }

    @Test
    fun `reconcileShareFormState preserves valid restored choices and falls back when session or computer disappears`() {
        val claude = AgentStatus(id = "claude-code", name = "Claude Code", state = "ready", isDefault = true)
        val codex = AgentStatus(id = "codex", name = "Codex", state = "ready")
        val saved = ShareFormState(
            targetMode = 1,
            selectedSession = SessionRef("host-2", "sess-2"),
            selectedHostId = "host-2",
            selectedProjectPath = "/repo/b",
            projectUserSelected = true,
            selectedAgentId = "codex",
            agentUserSelected = true,
            note = "Keep this note",
        )

        // Frame 0 after process death before hosts reconnect: saved IDs are kept, effective IDs are null.
        val coldFrame = reconcileShareFormState(
            state = saved,
            snapshot = ShareDestinationSnapshot(onlineHostIds = emptyList(), recentSessions = emptyList()),
        )
        assertNull(coldFrame.effectiveSession)
        assertNull(coldFrame.effectiveHostId)
        assertEquals(saved.selectedSession, coldFrame.state.selectedSession)
        assertEquals(saved.selectedHostId, coldFrame.state.selectedHostId)
        assertEquals(saved.selectedProjectPath, coldFrame.state.selectedProjectPath)
        assertEquals(saved.selectedAgentId, coldFrame.state.selectedAgentId)

        // Once hosts hydrate with the saved computer and session still online, selections are preserved.
        val hydrated = reconcileShareFormState(
            state = coldFrame.state,
            snapshot = ShareDestinationSnapshot(
                onlineHostIds = listOf("host-1", "host-2"),
                recentSessions = listOf(SessionRef("host-1", "sess-1"), SessionRef("host-2", "sess-2")),
                projectsByHost = mapOf("host-2" to listOf("/repo/a", "/repo/b")),
                agentsByHost = mapOf("host-2" to listOf(claude, codex)),
                defaultAgentByHost = mapOf("host-2" to "claude-code"),
            ),
        )
        assertEquals(SessionRef("host-2", "sess-2"), hydrated.effectiveSession)
        assertEquals("host-2", hydrated.effectiveHostId)
        assertEquals("/repo/b", hydrated.state.selectedProjectPath)
        assertEquals("codex", hydrated.state.selectedAgentId)
        assertTrue(hydrated.state.agentUserSelected)

        // When host-2 and sess-2 disappear, both fall back cleanly to defaults.
        val fallback = reconcileShareFormState(
            state = hydrated.state,
            snapshot = ShareDestinationSnapshot(
                onlineHostIds = listOf("host-1"),
                recentSessions = listOf(SessionRef("host-1", "sess-1")),
                projectsByHost = mapOf("host-1" to listOf("/repo/x")),
                agentsByHost = mapOf("host-1" to listOf(claude)),
                defaultAgentByHost = mapOf("host-1" to "claude-code"),
            ),
        )
        assertEquals(SessionRef("host-1", "sess-1"), fallback.effectiveSession)
        assertEquals("host-1", fallback.effectiveHostId)
        assertEquals("/repo/x", fallback.state.selectedProjectPath)
        assertEquals("claude-code", fallback.state.selectedAgentId)
        assertFalse(fallback.state.agentUserSelected)
        assertEquals("Keep this note", fallback.state.note)
    }

    @Test
    fun `reconcileShareFormState keeps restored destination on a second computer while it is still connecting and disables submit`() {
        val claude = AgentStatus(id = "claude-code", name = "Claude Code", state = "ready", isDefault = true)
        val codex = AgentStatus(id = "codex", name = "Codex", state = "ready")
        val saved = ShareFormState(
            targetMode = 1,
            selectedSession = SessionRef("host-2", "sess-2"),
            selectedHostId = "host-2",
            selectedProjectPath = "/repo/b",
            projectUserSelected = true,
            selectedAgentId = "codex",
            agentUserSelected = true,
            note = "Wait for host-2",
        )

        // Host-1 connects first while host-2 is still connecting: must keep host-2 and disable submission.
        val host2Connecting = reconcileShareFormState(
            state = saved,
            snapshot = ShareDestinationSnapshot(
                onlineHostIds = listOf("host-1"),
                connectingHostIds = setOf("host-2"),
                loadedHostIds = setOf("host-1"),
                recentSessions = listOf(SessionRef("host-1", "sess-1")),
                projectsByHost = mapOf("host-1" to listOf("/repo/a")),
                agentsByHost = mapOf("host-1" to listOf(claude)),
            ),
        )
        assertEquals(SessionRef("host-2", "sess-2"), host2Connecting.state.selectedSession)
        assertEquals("host-2", host2Connecting.state.selectedHostId)
        assertEquals("/repo/b", host2Connecting.state.selectedProjectPath)
        assertEquals("codex", host2Connecting.state.selectedAgentId)
        assertNull(host2Connecting.effectiveSession)
        assertNull(host2Connecting.effectiveHostId)
        assertFalse(
            canSubmitShare(
                copies = SharedCopies(),
                targetMode = 0,
                selectedSession = host2Connecting.effectiveSession,
                selectedHostId = host2Connecting.effectiveHostId,
            ),
        )
        assertFalse(
            canSubmitShare(
                copies = SharedCopies(),
                targetMode = 1,
                selectedSession = host2Connecting.effectiveSession,
                selectedHostId = host2Connecting.effectiveHostId,
            ),
        )

        // Host-2 connects online, before its session/project lists finish loading: keep restored choices.
        val host2LoadingLists = reconcileShareFormState(
            state = host2Connecting.state,
            snapshot = ShareDestinationSnapshot(
                onlineHostIds = listOf("host-1", "host-2"),
                connectingHostIds = emptySet(),
                loadedHostIds = setOf("host-1"),
                recentSessions = listOf(SessionRef("host-1", "sess-1")),
                projectsByHost = mapOf("host-1" to listOf("/repo/a")),
                agentsByHost = mapOf("host-1" to listOf(claude)),
            ),
        )
        assertEquals(SessionRef("host-2", "sess-2"), host2LoadingLists.state.selectedSession)
        assertNull(host2LoadingLists.effectiveSession)
        assertEquals("host-2", host2LoadingLists.effectiveHostId)
        assertEquals("/repo/b", host2LoadingLists.state.selectedProjectPath)
        assertEquals("codex", host2LoadingLists.state.selectedAgentId)

        // Host-2 finishes loading with sess-2 present: restores cleanly and enables submission.
        val host2Ready = reconcileShareFormState(
            state = host2LoadingLists.state,
            snapshot = ShareDestinationSnapshot(
                onlineHostIds = listOf("host-1", "host-2"),
                connectingHostIds = emptySet(),
                loadedHostIds = setOf("host-1", "host-2"),
                recentSessions = listOf(SessionRef("host-1", "sess-1"), SessionRef("host-2", "sess-2")),
                projectsByHost = mapOf("host-1" to listOf("/repo/a"), "host-2" to listOf("/repo/b")),
                agentsByHost = mapOf("host-1" to listOf(claude), "host-2" to listOf(claude, codex)),
            ),
        )
        assertEquals(SessionRef("host-2", "sess-2"), host2Ready.effectiveSession)
        assertEquals("host-2", host2Ready.effectiveHostId)
        assertEquals("/repo/b", host2Ready.state.selectedProjectPath)
        assertEquals("codex", host2Ready.state.selectedAgentId)
        assertTrue(
            canSubmitShare(
                copies = SharedCopies(),
                targetMode = 0,
                selectedSession = host2Ready.effectiveSession,
                selectedHostId = host2Ready.effectiveHostId,
            ),
        )

        // If host-2 instead turns out offline (leaves connectingHostIds without entering onlineHostIds), fall back.
        val host2Offline = reconcileShareFormState(
            state = host2Connecting.state,
            snapshot = ShareDestinationSnapshot(
                onlineHostIds = listOf("host-1"),
                connectingHostIds = emptySet(),
                loadedHostIds = setOf("host-1"),
                recentSessions = listOf(SessionRef("host-1", "sess-1")),
                projectsByHost = mapOf("host-1" to listOf("/repo/a")),
                agentsByHost = mapOf("host-1" to listOf(claude)),
            ),
        )
        assertEquals(SessionRef("host-1", "sess-1"), host2Offline.effectiveSession)
        assertEquals("host-1", host2Offline.effectiveHostId)
        assertEquals("/repo/a", host2Offline.state.selectedProjectPath)
        assertEquals("claude-code", host2Offline.state.selectedAgentId)
    }

    @Test
    fun `restored new session waits for the chosen computer's project and agent`(@TempDir tempDir: File) {
        val payload = ShareIncomingPayload("android.intent.action.SEND", "", "original", emptyList())
        val store = FakeSavedStateStore()
        val persistence = ShareDraftPersistence(store, ShareNoteSpillStore(tempDir))
        val draft = persistence.restoreOrInitialize(payload)
        val first = HostUiState(
            id = "host-1", name = "Office", loaded = true,
            projects = listOf(Project("/repo/a", "A")),
            agents = listOf(AgentStatus("other", "Other", "ready")),
        )
        val second = HostUiState(id = "host-2", name = first.name)
        val chosen = ShareFormState(
            targetMode = 1, selectedHostId = second.id, selectedProjectPath = "/repo/b",
            projectUserSelected = true, selectedAgentId = "codex", agentUserSelected = true, note = "edited",
        )
        fun restore(form: ShareFormState): ShareFormState {
            persistence.saveSync(draft.draftId, payload.signature(), form)
            val recreated = FakeSavedStateStore().apply { map.putAll(store.map) }
            return ShareDraftPersistence(recreated, ShareNoteSpillStore(tempDir)).restoreOrInitialize(payload).form
        }
        val restored = restore(chosen)
        assertEquals(chosen, restored)
        val projects = listOf(Project("/repo/b", "B"))
        val agents = first.agents + AgentStatus("codex", "Codex", "ready")
        fun submit(
            host: HostUiState,
            form: ShareFormState,
            expected: NewSessionTarget?,
            projectsReady: Boolean = false,
            agentsReady: Boolean = false,
        ) {
            val snapshot = shareDestinations(
                online = listOf(first, host), connectingHostIds = emptySet(), recentSessions = emptyList(),
                projectsReady = if (projectsReady) setOf(first.id, host.id) else setOf(first.id),
                agentsReady = if (agentsReady) setOf(first.id, host.id) else setOf(first.id),
            )
            val reconciled = reconcileShareFormState(form, snapshot)
            val target = reconciled.newSessionTarget(snapshot, form.note, emptyList())
            val enabled = canSubmitShareSegment(
                copies = SharedCopies(), segment = ShareTargetSegment.NEW_SESSION, selectedBot = null,
                selectedSession = null, selectedHostId = target?.hostId, hasPayload = true,
            )
            assertEquals(expected != null, enabled, "Button for $target")
            assertEquals(expected, target)
            assertEquals(form, reconciled.state)
        }
        submit(second, restored, null)
        // Another list or an offline cache can already have set loaded.
        submit(second.copy(loaded = true, projects = projects), restored, null, projectsReady = true)
        submit(second.copy(loaded = true, agents = agents), restored, null, agentsReady = true)
        submit(first.copy(id = second.id), restored, null)
        val ready = second.copy(loaded = true, projects = projects, agents = agents)
        val target = NewSessionTarget(second.id, "/repo/b", "codex", "edited", draftIsTyped = true)
        submit(ready, restored, target, projectsReady = true, agentsReady = true)
        val noProject = restore(chosen.copy(selectedProjectPath = null))
        val without = target.copy(projectPath = null, noProject = true)
        submit(ready.copy(projects = emptyList()), noProject, without, agentsReady = true)
        submit(ready, noProject, without, projectsReady = true, agentsReady = true)

        val removed = shareDestinations(
            online = listOf(first, first.copy(id = second.id)), connectingHostIds = emptySet(),
            recentSessions = emptyList(), projectsReady = setOf(second.id), agentsReady = setOf(second.id),
        )
        val unavailable = reconcileShareFormState(restored, removed)
        val pending = unavailable.newSessionTarget(removed, "edited", emptyList())
        assertEquals(target.copy(projectPath = "/repo/a"), pending)
        assertTrue(unavailable.state.agentUserSelected)
        val otherAccount = first.copy(id = second.id, settingsReadFinished = true)
        assertNull(sessionStartAgent(otherAccount, pending!!.agentId, pending.initialAccountChoice(null)))
    }

    @Test
    fun `share keeps the picked login across list changes but never restores it from saved state`(@TempDir tempDir: File) {
        val original = AgentStatus("codex", "Work", "ready", account = AgentAccount("account", "Work", id = "one"))
        val replacement = original.copy(account = original.account!!.copy(id = "two"))
        val host = HostUiState(id = "host", name = "Office", loaded = true, agents = listOf(replacement))
        val form = ShareFormState(
            targetMode = 1, selectedHostId = host.id, selectedAgentId = original.id,
            agentUserSelected = true, shareLogin = ShareLogin("one"),
        )
        val snapshot = shareDestinations(listOf(host), emptySet(), emptyList(), setOf(host.id), setOf(host.id))
        fun target(state: ShareFormState) =
            reconcileShareFormState(state, snapshot).newSessionTarget(snapshot, "draft", emptyList())!!
        val choice = target(form).initialAccountChoice(replacement)
        assertTrue(choice.matches(original))
        assertFalse(choice.matches(replacement))
        val payload = ShareIncomingPayload("android.intent.action.SEND", "", "draft", emptyList())
        val store = FakeSavedStateStore()
        val persistence = ShareDraftPersistence(store, ShareNoteSpillStore(tempDir))
        val draft = persistence.restoreOrInitialize(payload)
        persistence.saveSync(draft.draftId, payload.signature(), form)
        val restored = ShareDraftPersistence(store, ShareNoteSpillStore(tempDir)).restoreOrInitialize(payload).form
        assertNull(restored.shareLogin)
        assertEquals(original.id, target(restored).agentId)
        assertFalse(target(restored).initialAccountChoice(replacement).matches(replacement))
    }

    @Test
    fun `ShareActivity does not suppress recreation with android configChanges`() {
        val manifestFile = File("app/src/main/AndroidManifest.xml").takeIf { it.exists() }
            ?: File("src/main/AndroidManifest.xml")
        val doc = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
            .newDocumentBuilder()
            .parse(manifestFile)
        val activities = doc.getElementsByTagName("activity")
        var found = false
        for (i in 0 until activities.length) {
            val activity = activities.item(i) as? Element ?: continue
            val name = activity.getAttributeNS("http://schemas.android.com/apk/res/android", "name")
                .ifBlank { activity.getAttribute("android:name") }
            if (name == ".share.ShareActivity") {
                found = true
                val configChanges = activity.getAttributeNS("http://schemas.android.com/apk/res/android", "configChanges")
                    .ifBlank { activity.getAttribute("android:configChanges") }
                assertTrue(
                    configChanges.isBlank(),
                    "ShareActivity must rely on saved state rather than android:configChanges",
                )
            }
        }
        assertTrue(found, "ShareActivity entry not found in AndroidManifest.xml")
    }

    @Test
    fun shareFollowsLastUsedAgentWithoutMakingAnExplicitChoice() {
        val host = HostUiState(
            id = "host", name = "Office", loaded = true, settingsReadFinished = true,
            agents = listOf(AgentStatus("claude-code", "Claude Code", "ready"), AgentStatus("codex", "Codex", "ready")),
            defaultAgentUnset = "last", lastUsedAgentId = "codex",
        )
        val snapshot = shareDestinations(listOf(host), emptySet(), emptyList(), setOf(host.id), setOf(host.id))
        val form = reconcileShareFormState(ShareFormState(targetMode = 1), snapshot)
        assertEquals("codex", form.state.selectedAgentId)
        assertEquals(sessionStartAgent(host, null), form.state.selectedAgentId)
        assertFalse(form.state.agentUserSelected)
        assertNull(form.newSessionTarget(snapshot, "draft", emptyList())!!.agentId)

        val changed = host.copy(lastUsedAgentId = "claude-code")
        val next = shareDestinations(listOf(changed), emptySet(), emptyList(), setOf(host.id), setOf(host.id))
        assertEquals("claude-code", reconcileShareFormState(form.state, next).state.selectedAgentId)
    }

    @Test
    fun `share new session puts pinned projects ahead of recent projects in host pin order`() {
        val host = HostUiState(
            id = "host-1",
            name = "Office",
            loaded = true,
            noProject = NoProject(pinnedProjectOrder = listOf("/pin-first", "/pin-second")),
            projects = listOf(
                Project(path = "/recent", name = "Recent", lastOpenedAt = 500.0),
                Project(path = "/older", name = "Older", lastOpenedAt = 200.0),
                Project(path = "/pin-second", name = "Pin Second", lastOpenedAt = 50.0, pinnedAt = 1.0),
                Project(path = "/pin-first", name = "Pin First", lastOpenedAt = 10.0, pinnedAt = 2.0),
                Project(
                    path = "/pin-global",
                    name = "Pin Global",
                    lastOpenedAt = 5.0,
                    pinnedAt = 3.0,
                    pinScope = PinScope.SIDEBAR,
                ),
                Project(path = "/missing", name = "Missing", lastOpenedAt = 999.0, pinnedAt = 4.0, missing = true),
                Project(path = "/archived", name = "Archived", lastOpenedAt = 999.0, pinnedAt = 5.0, archivedAt = 1.0),
            ),
        )
        val expectedOrder = listOf("/pin-global", "/pin-first", "/pin-second", "/recent", "/older")
        val snapshot = shareDestinations(
            online = listOf(host),
            connectingHostIds = emptySet(),
            recentSessions = emptyList(),
            projectsReady = setOf(host.id),
            agentsReady = setOf(host.id),
        )
        assertEquals(expectedOrder, snapshot.projectsByHost[host.id])
        assertEquals(expectedOrder, shareActiveProjects(host).map { it.path })
        val reconciled = reconcileShareFormState(ShareFormState(targetMode = 1), snapshot)
        assertEquals("/pin-global", reconciled.state.selectedProjectPath)
    }
}
