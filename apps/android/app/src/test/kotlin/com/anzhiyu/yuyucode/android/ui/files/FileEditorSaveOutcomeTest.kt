package com.anzhiyu.yuyucode.android.ui.files

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class FileEditorSaveOutcomeTest {

    @Test
    fun `new file drafts keep the creation version even after another edit`() = runTest {
        val initial = resolveFileEditorInitialState("", EMPTY_FILE_VERSION, null)
        val draft = FileEditorDraft(
            hostId = "h", projectPath = "/p", filePath = "new.txt",
            text = "phone", baseVersion = initial.fileVersion, updatedAtMs = 1L,
        )
        val restored = resolveFileEditorInitialState("computer", "newer", draft)
        val channel = FixtureChannel().fail("files.write", "conflict")
        val failure = runCatching {
            HostClient(channel).writeEditorFile("/p", "new.txt", restored.editorText, restored.fileVersion)
        }.exceptionOrNull()
        assertEquals("conflict", (failure as? HostRpcException)?.code)
        assertEquals(JsonPrimitive(EMPTY_FILE_VERSION), channel.recorded.single().params["version"])
    }

    @Test
    fun `a versionless draft checks the computer and only an explicit overwrite skips the version`() = runTest {
        val channel = FixtureChannel()
            .respondJson("files.read", """{"kind":"text","size":8,"text":"computer","editable":true,"version":"newer"}""")
            .respondJson("files.write", """{"version":"saved","size":5}""")
        val client = HostClient(channel)
        assertNull(client.writeEditorFile("/p", "new.txt", "phone", null))
        assertEquals("files.read", channel.recorded.single().method)

        channel.fail("files.read", "offline")
        val failure = runCatching { client.writeEditorFile("/p", "new.txt", "phone", null) }.exceptionOrNull()
        assertEquals("offline", (failure as? HostRpcException)?.code)
        assertTrue(channel.recorded.none { it.method == "files.write" })

        client.writeEditorFile("/p", "new.txt", "phone", null, forceOverwrite = true)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("version"))
    }

    @Test
    fun `a versionless draft guards the write even when the file is still empty`() = runTest {
        val channel = FixtureChannel()
            .respondJson("files.read", """{"kind":"text","size":0,"text":"","editable":true,"version":"$EMPTY_FILE_VERSION"}""")
            .respondJson("files.write", """{"version":"saved","size":5}""")
        val written = HostClient(channel).writeEditorFile("/p", "new.txt", "phone", null)
        assertEquals("saved", written?.version)
        assertEquals(listOf("files.read", "files.write"), channel.recorded.map { it.method })
        assertEquals(JsonPrimitive(EMPTY_FILE_VERSION), channel.lastRequest?.params?.get("version"))
    }

    @Test
    fun `clean save closes editor and advances baseline to written snapshot`() {
        val outcome = resolveFileEditorSaveOutcome(
            savedText = "hello world",
            currentText = "hello world",
            writtenVersion = "sha256:v2",
        )

        assertEquals("hello world", outcome.baseText)
        assertEquals("sha256:v2", outcome.fileVersion)
        assertFalse(outcome.stillDirty)
        assertTrue(outcome.shouldClose)
    }

    @Test
    fun `edits typed during in-flight save keep editor dirty and open with written snapshot as baseline`() {
        val outcome = resolveFileEditorSaveOutcome(
            savedText = "hello world",
            currentText = "hello world + typed during save",
            writtenVersion = "sha256:v2",
        )

        assertEquals("hello world", outcome.baseText)
        assertEquals("sha256:v2", outcome.fileVersion)
        assertTrue(outcome.stillDirty)
        assertFalse(outcome.shouldClose)

        // A follow-up save with the updated text and no further concurrent edits settles cleanly.
        val followUp = resolveFileEditorSaveOutcome(
            savedText = "hello world + typed during save",
            currentText = "hello world + typed during save",
            writtenVersion = "sha256:v3",
        )
        assertEquals("hello world + typed during save", followUp.baseText)
        assertEquals("sha256:v3", followUp.fileVersion)
        assertFalse(followUp.stillDirty)
        assertTrue(followUp.shouldClose)
    }

    @Test
    fun `reverting concurrent edits back to saved snapshot before completion closes cleanly`() {
        val outcome = resolveFileEditorSaveOutcome(
            savedText = "line 1\nline 2",
            currentText = "line 1\nline 2",
            writtenVersion = "sha256:v4",
        )

        assertEquals("line 1\nline 2", outcome.baseText)
        assertFalse(outcome.stillDirty)
        assertTrue(outcome.shouldClose)
    }
}
