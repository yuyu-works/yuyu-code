package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class NewSessionDraftStoreTest {
    @TempDir
    lateinit var folder: File

    private fun store() = NewSessionDraftStore(folder, delayMillis = 60_000L)

    private fun NewSessionDraftStore.write(id: String, text: String, place: NewSessionPlace?) =
        edit(id) { it.copy(text = text, place = place) }

    private val app = NewSessionPlace("mac", "/app")
    private val site = NewSessionPlace("mac", "/site")

    private fun retryOnFlush(block: (NewSessionDraftStore) -> Unit): NewSessionDraftStore {
        val index = folder.resolve("drafts.json")
        val saved = folder.resolve("original")
        assertTrue(index.renameTo(saved))
        assertTrue(index.mkdir())
        val current = store()
        block(current)
        current.flushNow()
        assertTrue(index.delete())
        index.writeText("{")
        current.flushNow()
        assertEquals("{", index.readText())
        assertTrue(index.delete())
        assertTrue(saved.renameTo(index))
        current.flushNow()
        return store()
    }

    @Test
    @DisplayName("keep new-session drafts per account")
    fun keepNewSessionDraftsPerAccount1() {
        val original = store()
        original.write("paired", "document", app)
        original.write("local", "text", null)
        original.flushNow()
        val cold = retryOnFlush { it.claim("second", mapOf("mac" to "first")) }
        assertEquals("document", cold.read("paired", "first")?.text)
        assertEquals("text", cold.read("local", "second")?.text)
        assertNull(cold.latest())
    }

    @Test
    @DisplayName("keep new-session drafts per account")
    fun keepNewSessionDraftsPerAccount2() {
        val original = store()
        val files = listOf(NewSessionDraftFile(Attachment("f", "image", "a.png"), "/a.png"))
        val documents = listOf(NewSessionDraftDocument("note", "Notes"))
        original.edit("a", "first") { it.copy(text = "one", place = app, files = files, documents = documents) }
        original.edit("b", "second") { it.copy(text = "two", place = site) }
        original.write("other", "other", NewSessionPlace("other"))
        original.flushNow()
        val cold = retryOnFlush { it.removeHost("mac") }
        assertEquals(NewSessionDraft("a", text = "one", files = files, ownerId = "first"), cold.read("a", "first"))
        assertEquals(NewSessionDraft("b", text = "two", ownerId = "second"), cold.read("b", "second"))
        assertEquals("other", cold.read("other")?.place?.hostId)
    }

    @Test
    fun `New-session drafts are kept separately for each account`() {
        val copy = folder.resolve("files/photo/a.png")
        copy.parentFile.mkdirs()
        copy.writeText("image")
        val file = NewSessionDraftFile(Attachment(id = "f", type = "image", name = "a.png"), copy.path)
        val first = store()
        first.edit("a", "first") { it.copy(place = app, text = "first", files = listOf(file)) }
        first.edit("b", "second") { it.copy(place = site, text = "second") }
        first.flushNow()
        val again = store()
        assertNull(again.read("a", "second"))
        assertNull(again.latest())
        assertEquals("b", again.latest(ownerId = "second")?.id)
        again.warmUpAsync(now = copy.parentFile.lastModified() + 2 * DAY)
        again.flushNow()
        assertEquals("image", copy.readText())
        assertEquals(setOf(copy.path), again.referencedFilePaths())
        again.removeHost("mac")
        again.flushNow()
        val cold = store()
        assertNull(cold.read("a", "first")?.place)
        assertNull(cold.read("b", "second")?.place)
        assertEquals(listOf(file), cold.latest(ownerId = "first")?.files)
        assertEquals("second", cold.latest(ownerId = "second")?.text)
    }

    @Test
    @DisplayName("New-session drafts are kept separately for each account")
    fun newSessionDraftsPerAccount2() {
        val index = folder.resolve("drafts.json")
        index.writeText("{")
        val current = store()
        assertTrue(current.claim("first", emptyMap()).isEmpty())
        current.flushNow()
        assertEquals("{", index.readText())
        assertNull(current.referencedFilePaths())
        current.edit("a", "first") { it.copy(text = "new") }
        assertEquals("new", current.latest(ownerId = "first")?.text)
        current.flushNow()
        assertEquals("new", store().read("a", "first")?.text)
        assertNull(store().latest(ownerId = "second"))
    }

    @Test
    @DisplayName("New-session drafts are kept separately for each account")
    fun newSessionDraftsPerAccount3() {
        val photo = folder.resolve("files/copy/a.png")
        photo.parentFile.mkdirs()
        photo.writeText("image")
        val file = NewSessionDraftFile(Attachment(id = "f", type = "image", name = "a.png"), photo.path)
        val original = store()
        original.edit("a", "first") { it.copy(text = "old") }
        original.edit("b", "second") { it.copy(text = "other", files = listOf(file)) }
        original.edit("c", "first") { it.copy(text = "clear") }
        original.write("legacy", "older", app)
        original.flushNow()
        val index = folder.resolve("drafts.json")
        val saved = folder.resolve("original")
        assertTrue(index.renameTo(saved))
        assertTrue(index.mkdir())
        val current = store()
        current.write("local", "local", null)
        assertEquals(mapOf("local" to "first"), current.claim("first", mapOf("mac" to "second")))
        current.flushNow()
        assertTrue(index.isDirectory)
        assertFalse(folder.resolve("drafts.json.tmp").exists())
        current.edit("a", "first") { it.copy(text = "edited") }
        current.edit("c", "first") { it.copy(text = "") }
        current.edit("d", "first") { it.copy(text = "new") }
        current.warmUpAsync(now = photo.parentFile.lastModified() + 2 * DAY)
        current.flushNow()
        assertTrue(index.isDirectory)
        assertFalse(folder.resolve("drafts.json.tmp").exists())
        assertNull(current.referencedFilePaths())
        assertEquals("image", photo.readText())
        assertEquals("edited", current.read("a", "first")?.text)
        assertEquals("new", current.latest(ownerId = "first")?.text)
        assertNull(current.latest(ownerId = "second"))
        assertTrue(index.delete())
        assertTrue(saved.renameTo(index))
        assertEquals("other", current.read("b", "second")?.text)
        assertEquals("new", current.latest(ownerId = "first")?.text)
        current.flushNow()
        val cold = store()
        assertEquals("local", cold.read("local", "first")?.text)
        assertEquals("edited", cold.read("a", "first")?.text)
        assertEquals("new", cold.latest(ownerId = "first")?.text)
        assertNull(cold.read("c", "first"))
        assertEquals("other", cold.read("b", "second")?.text)
        assertEquals("older", cold.read("legacy", "second")?.text)
        assertEquals(setOf(photo.path), cold.referencedFilePaths())

        assertTrue(index.renameTo(saved))
        assertTrue(index.mkdir())
        val retry = store()
        retry.edit("d", "first") { it.copy(text = "continued") }
        retry.flushNow()
        assertTrue(index.delete())
        assertTrue(saved.renameTo(index))
        retry.flushNow()
        assertEquals("continued", store().read("d", "first")?.text)
        assertEquals(listOf(file), store().read("b", "second")?.files)
    }

    @Test
    fun `keeps text, files and mentions when the app starts again`() {
        val file = NewSessionDraftFile(Attachment(id = "f", type = "image", name = "a.png", mimeType = "image/png"), "/a.png")
        val mention = PluginMentionRef("linear", "issues", "ENG-1", "ENG-1", "Fix it")
        val before = store()
        before.edit("d") { it.copy(place = app, text = "Look at @ENG-1", files = listOf(file), pluginMentions = listOf(mention)) }
        before.flushNow()

        assertEquals(NewSessionDraft("d", app, "Look at @ENG-1", listOf(file), listOf(mention)), store().read("d"))
    }

    @Test
    fun `the explicit workspace stays with the draft across restarts`() {
        val place = app.copy(agentId = "codex", accountId = "first")
        val before = store()
        before.write("d", "Keep this", place)
        before.flushNow()
        assertEquals(place, store().read("d")?.place)
    }

    @Test
    fun `an emptied draft is gone`() {
        val before = store()
        before.write("d", "Hello", app)
        before.flushNow()
        before.write("d", "", app)
        assertNull(before.latest())
        before.flushNow()
        assertNull(store().read("d"))
    }

    @Test
    fun `a draft shows only where it was written`() {
        val store = store()
        store.write("app", "For the app", app)
        store.write("none", "No project", NewSessionPlace("mac", noProject = true))
        store.write("site", "For the site", site)
        store.write("other", "On the other computer", NewSessionPlace("linux", "/app"))

        assertEquals("other", store.latest()?.id)
        assertEquals("site", store.latest(hostId = "mac")?.id)
        assertEquals("app", store.latest(hostId = "mac", projectPath = "/app")?.id)
        assertEquals("none", store.latest(hostId = "mac", noProject = true)?.id)
        assertEquals("other", store.latest(hostId = "linux", projectPath = "/app")?.id)
        assertNull(store.latest(hostId = "linux", noProject = true))
        assertNull(store.latest(hostId = "windows"))
        assertNull(store.latest(hostId = "mac", projectPath = "/new"))
    }

    @Test
    fun `the draft changed last comes first`() {
        val store = store()
        store.write("a", "First", app)
        store.write("b", "Second", site)
        store.write("a", "First, more", app)
        assertEquals("a", store.latest()?.id)
        store.write("b", "Second", site)
        assertEquals("a", store.latest()?.id)
    }

    @Test
    fun `a removed computer leaves the text for another`() {
        val store = store()
        store.write("a", "Hello", app)
        store.removeHost("mac")
        assertEquals("Hello", store.latest(hostId = "linux")?.text)
        assertNull(store.latest(hostId = "mac", projectPath = "/app"))
    }

    @Test
    fun `removes only old copies no draft has`() {
        fun copy(name: String, age: Long): File = File(folder, "files/$name").apply {
            mkdirs()
            resolve("a.png").writeText("x")
            setLastModified(DAY * 10 - age)
        }
        val used = copy("used", age = DAY * 3)
        val unused = copy("unused", age = DAY * 3)
        val fresh = copy("fresh", age = 1_000L)
        val store = store()
        store.edit("d") {
            it.copy(files = listOf(NewSessionDraftFile(Attachment(id = "f", type = "file", name = "a.png"), "$used/a.png")))
        }
        store.warmUpAsync(now = DAY * 10)
        store.flushNow()
        assertTrue(used.exists())
        assertTrue(fresh.exists())
        assertFalse(unused.exists())
    }

    @Test
    fun `unreadable and newer drafts keep old attachments during cleanup`() {
        val copy = File(folder, "files/copy").apply { mkdirs() }
        val file = File(copy, "a.png").apply { writeText("draft") }
        for (raw in listOf("{", """{"version":2,"drafts":[]}""")) {
            File(folder, "drafts.json").writeText(raw)
            val store = store()
            store.warmUpAsync(now = copy.lastModified() + 2 * DAY)
            store.flushNow()
            assertTrue(file.exists())
            assertNull(store.referencedFilePaths())
        }
    }

    private companion object {
        const val DAY = 24L * 60 * 60 * 1000
    }
}
