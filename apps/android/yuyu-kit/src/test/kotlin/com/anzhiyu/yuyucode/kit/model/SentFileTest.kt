package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class SentFileTest {
    private val file = Attachment("id", "file", "notes.md", uri = "docs/notes.md")

    @Test
    fun localFilesKeepTheirOriginalPathForTheSessionRouter() {
        for (uri in listOf("docs/notes.md", "file:///tmp/a%20b.wav", "C:\\docs\\demo.mp4", "a#b%20c.txt")) {
            assertEquals(uri, file.copy(uri = uri).sentFileTarget())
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
