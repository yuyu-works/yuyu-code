package com.anzhiyu.yuyucode.android.ui.files

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.util.Base64

class FileDownloadRetryTest {
    private val toasts = mutableListOf<Pair<String, (() -> Unit)?>>()

    private fun attempt(current: () -> Boolean = { true }, retry: () -> Unit = {}, download: suspend () -> Unit) =
        runBlocking { runFileDownload("Studio", { message, again -> toasts += message to again }, current, retry, download) }

    @Test
    fun `a file that changed is downloaded again from its start`(@TempDir root: File) {
        val offsets = mutableListOf<Long>()
        val channel = FixtureChannel().handle("file.read") { params ->
            val offset = params.long("offset")!!
            offsets += offset
            // The first download meets a new version after its first part.
            if (offsets.size == 2) throw HostRpcException("conflict", "File changed")
            val text = (if (offsets.size == 1) "old!" else "new!").toByteArray()
            val part = text.copyOfRange(offset.toInt(), minOf(text.size, offset.toInt() + params.int("length")!!))
            buildJsonObject {
                put("name", "a.txt")
                put("size", text.size)
                put("offset", offset)
                put("length", part.size)
                putJsonObject("bytes") { put("\$bytes", Base64.getEncoder().encodeToString(part)) }
            }
        }
        val saved = mutableListOf<String>()
        fun download() {
            attempt(retry = ::download) {
                val (file) = HostClient(channel).downloadFileToDir(root, "a.txt", "/work", chunkSize = 2)
                saved += file.readText()
            }
        }

        download()
        val (message, retry) = toasts.single()
        assertEquals(YuyuStrings.t("The file changed during download. Try again."), message)
        assertEquals(emptyList<String>(), saved)
        assertNotNull(retry)
        retry!!.invoke()

        assertEquals(listOf("new!"), saved)
        assertEquals(listOf(0L, 2L, 0L, 2L), offsets)
        assertEquals(1, toasts.size)
    }

    @Test
    fun `a download the computer was lost in names it and can be tried again`(@TempDir root: File) {
        var retries = 0
        for (code in listOf("host_restarted", "offline", "timeout")) {
            val lost = HostClient(FixtureChannel().fail("file.read", code))
            attempt(retry = { retries++ }) { lost.downloadFileToDir(root, "a.txt", "/work") }
            val (message, retry) = toasts.last()
            assertTrue("Studio" in message, message)
            assertNotNull(retry, code)
            retry!!.invoke()
        }
        assertEquals(3, retries)
    }

    @Test
    fun `other failures and a cancelled download offer no retry`(@TempDir root: File) {
        val denied = HostClient(FixtureChannel().respondJson("file.read", """{"kind":"forbidden"}"""))
        attempt { denied.downloadFileToDir(root, "a.txt", "/work") }
        attempt { throw IOException("No space left on device") }
        attempt { throw CancellationException("cancelled") }
        assertEquals(3, toasts.size)
        for ((message, retry) in toasts) assertNull(retry, message)
    }

    @Test
    fun `retry does nothing after the page shows something else`() {
        var shown = true
        var retries = 0
        val changed = HostClient(FixtureChannel().fail("file.read", "conflict"))
        attempt(current = { shown }, retry = { retries++ }) { changed.downloadFileToDir(File("unused"), "a.txt") }
        val retry = toasts.single().second!!
        shown = false
        retry()
        assertEquals(0, retries)
        shown = true
        retry()
        assertEquals(1, retries)
    }
}
