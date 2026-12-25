package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class LargeFileDiffTest {
    @Test
    fun `decodes and resolves large file diff carrying unified patch with no-newline markers`() {
        val patch = listOf(
            "diff --git a/big.json b/big.json",
            "index 1111111..2222222 100644",
            "--- a/big.json",
            "+++ b/big.json",
            "@@ -10,3 +10,3 @@ section",
            "   \"a\": 1,",
            "-  \"b\": 2,",
            "+  \"b\": 3,",
            "   \"c\": 4",
            "@@ -50000 +50000,2 @@",
            "-  \"tail\": false",
            "\\ No newline at end of file",
            "+  \"tail\": true,",
            "+  \"done\": 1",
            "\\ No newline at end of file",
        ).joinToString("\n")
        val escapedPatch = patch
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
        val payload = """
            {
              "path": "big.json",
              "oldText": null,
              "newText": null,
              "binary": false,
              "tooLarge": true,
              "patch": "$escapedPatch"
            }
        """.trimIndent()

        val diff = ModelJson.decodeFromString<FileDiff>(payload)
        assertTrue(diff.tooLarge)
        assertEquals(patch, diff.patch)
        assertNull(diff.tooLargeReason)

        val preview = diff.resolvePreview()
        assertTrue(preview is FileDiffPreview.Patch)
        val parsed = (preview as FileDiffPreview.Patch).diff
        assertEquals(3, parsed.insertions)
        assertEquals(2, parsed.deletions)
        assertEquals(2, parsed.hunks.size)
        assertEquals("@@ -10,3 +10,3 @@", parsed.hunks[0].header)
        assertEquals("@@ -50000,1 +50000,2 @@", parsed.hunks[1].header)
        assertEquals(50001, parsed.maxLineNumber)
        assertEquals(7, parsed.lines.size)
        assertEquals(DiffLine(DiffLine.Kind.CONTEXT, "  \"a\": 1,", 10, 10), parsed.lines[0])
        assertEquals(DiffLine(DiffLine.Kind.REMOVED, "  \"b\": 2,", 11, null), parsed.lines[1])
        assertEquals(DiffLine(DiffLine.Kind.ADDED, "  \"b\": 3,", null, 11), parsed.lines[2])
        assertEquals(DiffLine(DiffLine.Kind.CONTEXT, "  \"c\": 4", 12, 12), parsed.lines[3])
        assertEquals(
            DiffLine(DiffLine.Kind.REMOVED, "  \"tail\": false", 50000, null, noNewlineAtEndOfFile = true),
            parsed.lines[4],
        )
        assertEquals(DiffLine(DiffLine.Kind.ADDED, "  \"tail\": true,", null, 50000), parsed.lines[5])
        assertEquals(
            DiffLine(DiffLine.Kind.ADDED, "  \"done\": 1", null, 50001, noNewlineAtEndOfFile = true),
            parsed.lines[6],
        )
    }

    @Test
    fun `decodes and resolves tooLargeReason without patch and tolerates unknown future reasons`() {
        val cases = listOf(
            "diff-too-large" to FileDiffTooLargeReason.DIFF_TOO_LARGE,
            "long-lines" to FileDiffTooLargeReason.LONG_LINES,
            "file-too-large" to FileDiffTooLargeReason.FILE_TOO_LARGE,
        )
        for ((wire, expected) in cases) {
            val payload = """
                {
                  "path": "huge.json",
                  "oldText": null,
                  "newText": null,
                  "binary": false,
                  "tooLarge": true,
                  "tooLargeReason": "$wire"
                }
            """.trimIndent()
            val diff = ModelJson.decodeFromString<FileDiff>(payload)
            assertNull(diff.patch)
            assertEquals(expected, diff.resolvedTooLargeReason)
            assertEquals(FileDiffPreview.TooLarge(expected, legacy = false), diff.resolvePreview())
        }

        val futurePayload = """
            {
              "path": "future.json",
              "binary": false,
              "tooLarge": true,
              "tooLargeReason": "future-reason"
            }
        """.trimIndent()
        val futureDiff = ModelJson.decodeFromString<FileDiff>(futurePayload)
        assertNull(futureDiff.resolvedTooLargeReason)
        assertEquals(
            FileDiffPreview.TooLarge(FileDiffTooLargeReason.FILE_TOO_LARGE, legacy = true),
            futureDiff.resolvePreview(),
        )
    }

    @Test
    fun `preserves legacy payload without patch or reason and falls back on malformed patch`() {
        val legacyPayload = """
            {
              "path": "legacy.json",
              "oldText": null,
              "newText": null,
              "binary": false,
              "tooLarge": true
            }
        """.trimIndent()
        val legacy = ModelJson.decodeFromString<FileDiff>(legacyPayload)
        assertTrue(legacy.tooLarge)
        assertNull(legacy.patch)
        assertNull(legacy.tooLargeReason)
        assertEquals(
            FileDiffPreview.TooLarge(FileDiffTooLargeReason.FILE_TOO_LARGE, legacy = true),
            legacy.resolvePreview(),
        )

        val malformed = FileDiff(
            path = "broken.json",
            binary = false,
            tooLarge = true,
            patch = "diff --git a/broken.json b/broken.json\n",
            tooLargeReason = "diff-too-large",
        )
        assertEquals(
            FileDiffPreview.TooLarge(FileDiffTooLargeReason.DIFF_TOO_LARGE, legacy = false),
            malformed.resolvePreview(),
        )
        assertNull(LineDiff.parseUnifiedOrNull("@@ -1,1 +1,1 @@\n\\ No newline at end of file\n-a\n+b"))
    }

    @Test
    fun `parses CRLF and zero-count hunks with accurate line numbers`() {
        val patch = listOf(
            "diff --git a/f.txt b/f.txt",
            "@@ -10,0 +11,2 @@",
            "+added 1",
            "+added 2",
            "@@ -20,2 +22,0 @@",
            "-deleted 1",
            "-deleted 2",
        ).joinToString("\r\n")
        val parsed = LineDiff.parseUnifiedOrNull(patch)
        assertNotNull(parsed)
        parsed!!
        assertEquals(2, parsed.insertions)
        assertEquals(2, parsed.deletions)
        assertEquals(2, parsed.hunks.size)
        assertEquals(DiffLine(DiffLine.Kind.ADDED, "added 1", null, 11), parsed.lines[0])
        assertEquals(DiffLine(DiffLine.Kind.ADDED, "added 2", null, 12), parsed.lines[1])
        assertEquals(DiffLine(DiffLine.Kind.REMOVED, "deleted 1", 20, null), parsed.lines[2])
        assertEquals(DiffLine(DiffLine.Kind.REMOVED, "deleted 2", 21, null), parsed.lines[3])
        assertFalse(parsed.lines[0].noNewlineAtEndOfFile)
    }
}
