package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class SentFileTest {
    private val file = Attachment("id", "file", "notes.md", uri = "docs/notes.md")

    @Test
    fun twoGiBLinkKeepsItsNameSizeAndHostAction() {
        val ref = ModelJson.decodeFromString<ContentRef>(
            """{"kind":"attachment","attachment":{"id":"a","type":"file","name":"notes.txt",
                "uri":"/tmp/notes.txt","size":2147483648,"mimeType":"text/plain"}}""",
        ) as ContentRef.AttachmentRef
        val attachment = ref.attachment
        assertEquals(2147483648L, attachment.size)
        assertEquals("notes.txt", attachment.name)
        assertEquals("text/plain", attachment.mimeType)
        assertEquals(SentFile.Host("/tmp/notes.txt"), attachment.sentFile(listOf("/work")))
    }

    @Test
    fun exportUsesOnlyTheAttachmentTypeOrTheActualFileExtension() {
        fun resolve(attachment: String?, name: String) =
            sentFileMimeType(attachment, name) { if (it == "txt") "text/plain" else null }

        assertEquals("text/csv", resolve("text/csv; charset=utf-8", "notes.txt"))
        assertEquals("application/pdf", resolve("application/pdf", "no-extension"))
        assertEquals("text/plain", resolve(null, "notes.TXT"))
        assertEquals("text/plain", resolve("application/octet-stream", "notes.txt"))
        assertNull(resolve(null, "no-extension"))
        assertNull(resolve("*/*", "unknown.zzz"))
        assertNull(resolve("application/octet-stream", "unknown.zzz"))
        assertNull(resolve("invalid", "no-extension"))
    }

    @Test
    fun localFilesKeepTheirOriginalPathForTheSessionRouter() {
        for (uri in listOf("docs/notes.md", "file:///tmp/a%20b.wav", "C:\\docs\\demo.mp4", "a#b%20c.txt")) {
            assertEquals(uri, file.copy(uri = uri).sentFileTarget())
        }
    }

    @Test
    fun savedCopiesWinAndOnlyExplicitHostPathsCanLeaveTheProject() {
        val roots = listOf("/work/tree", "/work")
        assertEquals(SentFile.Saved("hash"), file.copy(blob = " hash ", uri = "/tmp/new").sentFile(roots))
        assertEquals(SentFile.Local("docs/notes.md"), file.sentFile(roots))
        assertEquals(SentFile.Local("/work/tree/a.txt"), file.copy(uri = "/work/tree/a.txt").sentFile(roots))
        assertEquals(SentFile.Host("/tmp/a b.md"), file.copy(uri = "file:///tmp/a%20b.md").sentFile(roots))
        assertEquals(SentFile.Host("C:/docs/demo.txt"), file.copy(uri = "C:/docs/demo.txt").sentFile(roots))
        assertEquals(SentFile.Folder("/work/tree/docs"), file.copy(type = "folder", uri = "docs").sentFile(roots))
        assertEquals(SentFile.Folder("/tmp/d"), file.copy(uri = "/tmp/d/").sentFile(roots))
        assertNull(file.copy(type = "folder").sentFile(emptyList()))
        for (bad in listOf("file://remote/tmp/x", "/tmp/%2e%2e/a", "%2F%2Fserver/a", "https://host/a", "a%00b", "x/*")) {
            assertNull(file.copy(uri = bad).sentFile(roots), bad)
            assertNull(file.copy(type = "folder", uri = bad).sentFile(roots), bad)
        }
    }

    @Test
    fun neverOpenAnotherTargetInPlaceOfAnAttachment() {
        assertNull(file.copy(blob = "snapshot").sentFileTarget())
        assertNull(file.copy(type = "folder").sentFileTarget())
        for (uri in listOf(null, "", "foo/", "file://other/docs", "../a.mp4", "a/%2e%2e/b.wav",
            "https://example.org", "yuyu://session/x", "file:///tmp/*.pdf", "\\\\host\\share", "a\u0000b")) {
            assertNull(file.copy(uri = uri).sentFileTarget(), uri)
        }
    }
}
