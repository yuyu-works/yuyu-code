package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.readMediaWithFallback
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import java.util.Base64

class LocalFileLinkTest {

    @Test
    fun `identifies local targets and external links accurately`() {
        assertTrue(LocalFileLink.isLocalTarget("README.md"))
        assertTrue(LocalFileLink.isLocalTarget("./src/App.kt"))
        assertTrue(LocalFileLink.isLocalTarget("/Users/alice/work/README.md"))
        assertTrue(LocalFileLink.isLocalTarget("file:///Users/alice/work/README.md"))
        assertTrue(LocalFileLink.isLocalTarget("FILE:///C:/Users/Alice/README.md"))
        assertTrue(LocalFileLink.isLocalTarget("""C:\Users\Alice\README.md"""))
        assertTrue(LocalFileLink.isLocalTarget("c:/Users/Alice/README.md"))

        assertFalse(LocalFileLink.isLocalTarget(""))
        assertFalse(LocalFileLink.isLocalTarget("   "))
        assertFalse(LocalFileLink.isLocalTarget("#section-1"))
        assertFalse(LocalFileLink.isLocalTarget("//cdn.example.com/a.png"))
        assertFalse(LocalFileLink.isLocalTarget("https://github.com/KettuAI/android/issues/38"))
        assertFalse(LocalFileLink.isLocalTarget("http://localhost:3000"))
        assertFalse(LocalFileLink.isLocalTarget("mailto:hi@kettu.sh"))
        assertFalse(LocalFileLink.isLocalTarget("vscode://file/tmp/a.kt"))
        assertFalse(LocalFileLink.isLocalTarget("javascript:alert(1)"))

        assertTrue(LocalFileLink.isExternalLink("https://kettu.sh"))
        assertTrue(LocalFileLink.isExternalLink("HTTP://example.com/path"))
        assertTrue(LocalFileLink.isExternalLink("mailto:hi@kettu.sh"))
        assertFalse(LocalFileLink.isExternalLink("https://"))
        assertFalse(LocalFileLink.isExternalLink("http://"))
        assertFalse(LocalFileLink.isExternalLink("mailto:"))
        assertFalse(LocalFileLink.isExternalLink("file:///etc/passwd"))
        assertFalse(LocalFileLink.isExternalLink("javascript:alert(1)"))
        assertFalse(LocalFileLink.isExternalLink("intent://scan/#Intent;end"))
        assertFalse(LocalFileLink.isExternalLink("#heading"))
    }

    @Test
    fun `splits line number suffixes across colon and hash forms`() {
        assertEquals("scripts/qa.py" to 42, LocalFileLink.splitLineSuffix("scripts/qa.py:42"))
        assertEquals("scripts/qa.py" to 42, LocalFileLink.splitLineSuffix("scripts/qa.py:42:8"))
        assertEquals("scripts/qa.py" to 42, LocalFileLink.splitLineSuffix("scripts/qa.py:42-50"))
        assertEquals("scripts/qa.py" to 42, LocalFileLink.splitLineSuffix("scripts/qa.py:42–50"))
        assertEquals("scripts/qa.py" to 10, LocalFileLink.splitLineSuffix("scripts/qa.py#L10"))
        assertEquals("scripts/qa.py" to 10, LocalFileLink.splitLineSuffix("scripts/qa.py#L10-L25"))
        assertEquals("scripts/qa.py" to 10, LocalFileLink.splitLineSuffix("scripts/qa.py#L10-25"))
        assertEquals("scripts/qa.py" to null, LocalFileLink.splitLineSuffix("scripts/qa.py:0"))
        assertEquals("scripts/qa.py" to null, LocalFileLink.splitLineSuffix("scripts/qa.py#L0"))
        assertEquals("""C:\Users\Alice\app.kt""" to 15, LocalFileLink.splitLineSuffix("""C:\Users\Alice\app.kt:15"""))
        assertEquals("""C:\Users\Alice\app.kt""" to null, LocalFileLink.splitLineSuffix("""C:\Users\Alice\app.kt"""))
    }

    @Test
    fun `classifies POSIX project files from file URIs, absolute paths, and relative paths`() {
        val project = "/Users/alice/work/shop"

        assertEquals(
            LocalFileLink.Action.ProjectFile("README.md", null),
            LocalFileLink.classify("file:///Users/alice/work/shop/README.md", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("README.md", 10),
            LocalFileLink.classify("file://localhost/Users/alice/work/shop/README.md#L10-L20", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("README.md", null),
            LocalFileLink.classify("file:///Users/alice/work/shop/README.md", "$project/"),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("My Notes/plan.md", 7),
            LocalFileLink.classify("file:///Users/alice/work/shop/My%20Notes/plan.md#L7", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/验收明细.md", null),
            LocalFileLink.classify("file:///Users/alice/work/shop/docs/%E9%AA%8C%E6%94%B6%E6%98%8E%E7%BB%86.md", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("My Notes/验收明细.md", 12),
            LocalFileLink.classify("file:///Users/alice/work/shop/My Notes/验收明细.md#L12", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("c++/a+b.cpp", 5),
            LocalFileLink.classify("file:///Users/alice/work/shop/c++/a+b.cpp#L5", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/guide.md", null),
            LocalFileLink.classify("file:///Users/alice/work/shop/docs/guide.md#installation", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/guide.md", null),
            LocalFileLink.classify("docs/guide.md#installation", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("scripts/qa.py", 42),
            LocalFileLink.classify("scripts/qa.py:42", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("scripts/qa.py", 10),
            LocalFileLink.classify("./scripts/qa.py#L10-L25", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/README.md", null),
            LocalFileLink.classify("docs/sub/../README.md", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/验收明细.md", null),
            LocalFileLink.classify("/Users/alice/work/shop/docs/验收明细.md", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("scripts/qa.py", 42),
            LocalFileLink.classify("file:///Users/alice/work/shop/scripts/qa.py:42", project),
        )
    }

    @Test
    fun `classifies Windows project paths case-insensitively and rejects other drives`() {
        val project = """C:\Users\Alice\Shop"""

        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/readme.md", 3),
            LocalFileLink.classify("file:///c:/users/alice/shop/docs/readme.md#L3", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("src/App.kt", 15),
            LocalFileLink.classify("""C:\Users\Alice\Shop\src\App.kt:15""", project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/readme.md", null),
            LocalFileLink.classify("file:///C%3A/Users/Alice/Shop/docs/readme.md", """C:\Users\Alice\Shop\"""),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("""D:\Other\secret.txt""", LocalFileLink.UnreadableReason.OUTSIDE_PROJECT),
            LocalFileLink.classify("""D:\Other\secret.txt""", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable(
                """C:\Users\Alice\Shop\sub\..\..\secret.txt""",
                LocalFileLink.UnreadableReason.TRAVERSAL,
            ),
            LocalFileLink.classify("""C:\Users\Alice\Shop\sub\..\..\secret.txt""", project),
        )
        // Directory name containing a dot should not confuse media extension checks on Windows paths.
        assertEquals(
            LocalFileLink.Action.ProjectFile("dir.png/Makefile", null),
            LocalFileLink.classify("""C:\Users\Alice\Shop\dir.png\Makefile""", project),
        )
    }

    @Test
    fun `enforces project boundary, traversal, UNC, glob, and invalid target checks`() {
        val project = "/Users/alice/work/shop"

        assertEquals(
            LocalFileLink.Action.Unreadable("../../etc/passwd", LocalFileLink.UnreadableReason.TRAVERSAL),
            LocalFileLink.classify("../../etc/passwd", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("../../etc/passwd", LocalFileLink.UnreadableReason.TRAVERSAL),
            LocalFileLink.classify("..%2F..%2Fetc%2Fpasswd", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable(
                "/Users/alice/work/shop/docs/../../etc/passwd",
                LocalFileLink.UnreadableReason.TRAVERSAL,
            ),
            LocalFileLink.classify("file:///Users/alice/work/shop/docs/..%2F..%2Fetc/passwd", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable(
                "/Users/alice/work/shop-other/secret.md",
                LocalFileLink.UnreadableReason.OUTSIDE_PROJECT,
            ),
            LocalFileLink.classify("/Users/alice/work/shop-other/secret.md", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("/etc/passwd", LocalFileLink.UnreadableReason.OUTSIDE_PROJECT),
            LocalFileLink.classify("/etc/passwd", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("~/notes.md", LocalFileLink.UnreadableReason.OUTSIDE_PROJECT),
            LocalFileLink.classify("~/notes.md", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("file://evil.example/share/qa-1.jpg", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify("file://evil.example/share/qa-1.jpg", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("file:////server/share/doc.md", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify("file:////server/share/doc.md", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("""\\server\share\qa-1.jpg""", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify("""\\server\share\qa-1.jpg""", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("qa-*.jpg", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify("qa-*.jpg", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("docs/", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify("docs/", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable(".", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify(".", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("file:///Users/alice/bad%ZZ.md", LocalFileLink.UnreadableReason.INVALID),
            LocalFileLink.classify("file:///Users/alice/bad%ZZ.md", project),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("README.md", LocalFileLink.UnreadableReason.OUTSIDE_PROJECT),
            LocalFileLink.classify("README.md", null),
        )
        assertNull(LocalFileLink.classify("https://example.com/qa-1.jpg", project))
        assertNull(LocalFileLink.classify("mailto:hi@kettu.sh", project))
        assertNull(LocalFileLink.classify("#section-1", project))
    }

    @Test
    fun `classifies image, video, and audio links consistently with iOS`() {
        val project = "/Users/alice/work/shop"

        assertEquals(
            LocalFileLink.Action.Media("spu1/qa-1.jpg", MediaKind.IMAGE),
            LocalFileLink.classify("spu1/qa-1.jpg", project),
        )
        assertEquals(
            LocalFileLink.Action.Media("./spu1/qa-1.PNG", MediaKind.IMAGE),
            LocalFileLink.classify("./spu1/qa-1.PNG", project),
        )
        assertEquals(
            LocalFileLink.Action.Media("/Users/alice/Desktop/中文/qa-1.jpg", MediaKind.IMAGE),
            LocalFileLink.classify("/Users/alice/Desktop/中文/qa-1.jpg", project),
        )
        assertEquals(
            LocalFileLink.Action.Media("file:///Users/alice/My%20Shots/qa-1.jpg", MediaKind.IMAGE),
            LocalFileLink.classify("file:///Users/alice/My%20Shots/qa-1.jpg#L1", project),
        )
        assertEquals(
            LocalFileLink.Action.Media("demos/run.mp4", MediaKind.VIDEO),
            LocalFileLink.classify("demos/run.mp4", project),
        )
        assertEquals(
            LocalFileLink.Action.Audio("audio/clip.mp3"),
            LocalFileLink.classify("audio/clip.mp3", project),
        )
        assertEquals(
            LocalFileLink.Action.Media("diagrams/flow.svg", MediaKind.IMAGE),
            LocalFileLink.classify("diagrams/flow.svg", project),
        )
        assertEquals(
            LocalFileLink.Action.Media("a#b/qa-1.jpg", MediaKind.IMAGE),
            LocalFileLink.classify("a%23b/qa-1.jpg", project),
        )
    }

    @Test
    fun `resolves relative paths inside previewed Markdown files`() {
        val project = "/Users/alice/work/shop"

        assertEquals(
            "docs/img/qa-1.jpg",
            LocalFileLink.resolveRelativeMedia("./img/qa-1.jpg", relativeToFile = "docs/report.md", projectPath = project),
        )
        assertEquals(
            "assets/qa-1.jpg",
            LocalFileLink.resolveRelativeMedia("../assets/qa-1.jpg", relativeToFile = "docs/report.md", projectPath = project),
        )
        assertNull(
            LocalFileLink.resolveRelativeMedia("../../outside.jpg", relativeToFile = "docs/report.md", projectPath = project),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("scripts/qa.py", 12),
            LocalFileLink.classify("../scripts/qa.py:12", projectPath = project, relativeToFile = "docs/report.md"),
        )
        assertEquals(
            LocalFileLink.Action.ProjectFile("docs/sibling.md", null),
            LocalFileLink.classify("sibling.md", projectPath = project, relativeToFile = "docs/report.md"),
        )
        assertEquals(
            LocalFileLink.Action.Unreadable("../../outside.md", LocalFileLink.UnreadableReason.TRAVERSAL),
            LocalFileLink.classify("../../outside.md", projectPath = project, relativeToFile = "docs/report.md"),
        )
        assertEquals(
            LocalFileLink.Action.Media("docs/img/qa-1.jpg", MediaKind.IMAGE),
            LocalFileLink.classify("./img/qa-1.jpg", projectPath = project, relativeToFile = "docs/report.md"),
        )
    }

    @Test
    fun `generates media read candidates and display names across raw and encoded forms`() {
        val encodedFileUri = "file:///Users/alice/%E4%B8%AD%E6%96%87/My%20Shots/qa-1.jpg"
        val fileCandidates = MediaReferences.readCandidates(encodedFileUri)
        assertEquals(encodedFileUri, fileCandidates.first())
        assertTrue("/Users/alice/中文/My Shots/qa-1.jpg" in fileCandidates)
        assertTrue("file:///Users/alice/中文/My Shots/qa-1.jpg" in fileCandidates)
        assertEquals("qa-1.jpg", MediaReferences.displayName(encodedFileUri))

        val hashFileUri = "file:///Users/alice/a%23b/qa-1.jpg"
        val hashCandidates = MediaReferences.readCandidates(hashFileUri)
        assertEquals(hashFileUri, hashCandidates.first())
        assertTrue("/Users/alice/a#b/qa-1.jpg" in hashCandidates)
        // Must not emit an unencoded `file:` URI containing `#` that would truncate the path.
        assertFalse("file:///Users/alice/a#b/qa-1.jpg" in hashCandidates)

        val rawCjkPath = "/Users/alice/中文目录/My Shots/qa-1.jpg"
        val pathCandidates = MediaReferences.readCandidates(rawCjkPath)
        assertEquals(rawCjkPath, pathCandidates.first())
        assertTrue("/Users/alice/%E4%B8%AD%E6%96%87%E7%9B%AE%E5%BD%95/My%20Shots/qa-1.jpg" in pathCandidates)
    }

    @Test
    fun `readMediaWithFallback recovers from forbidden encoded file URI and prefers notFound over forbidden`() = runTest {
        val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        val requested = mutableListOf<String>()

        val grantedChannel = object : HostChannel {
            override suspend fun request(method: String, params: JsonObject): JsonElement {
                assertEquals("media.read", method)
                val path = params.str("path") ?: ""
                requested.add(path)
                return if (path == "/Users/alice/中文/qa-1.jpg") {
                    buildJsonObject {
                        put("kind", "granted")
                        put(
                            "media",
                            buildJsonObject {
                                put("name", "qa-1.jpg")
                                put("kind", "image")
                                put("mimeType", "image/png")
                                put("size", pngBytes.size)
                            },
                        )
                        put("offset", 0)
                        put("length", pngBytes.size)
                        put("bytes", Base64.getEncoder().encodeToString(pngBytes))
                    }
                } else {
                    buildJsonObject { put("kind", "forbidden") }
                }
            }

            override val events: Flow<HostEvent> = emptyFlow()
        }

        val encodedUri = "file:///Users/alice/%E4%B8%AD%E6%96%87/qa-1.jpg"
        val answer = HostClient(grantedChannel).readMediaWithFallback(
            projectPath = "/Users/alice/work/shop",
            path = encodedUri,
            sessionId = "s-1",
        )
        assertTrue(answer is MediaRead.Granted)
        val granted = answer as MediaRead.Granted
        assertEquals("qa-1.jpg", granted.media.name)
        assertArrayEquals(pngBytes, granted.bytes)
        assertEquals(listOf(encodedUri, "/Users/alice/中文/qa-1.jpg"), requested)

        val notFoundChannel = object : HostChannel {
            override suspend fun request(method: String, params: JsonObject): JsonElement {
                val path = params.str("path") ?: ""
                val kind = if (path == "/Users/alice/中文/missing.jpg") "not_found" else "forbidden"
                return buildJsonObject { put("kind", kind) }
            }

            override val events: Flow<HostEvent> = emptyFlow()
        }

        val fallbackFailure = HostClient(notFoundChannel).readMediaWithFallback(
            projectPath = "/Users/alice/work/shop",
            path = "file:///Users/alice/%E4%B8%AD%E6%96%87/missing.jpg",
            sessionId = "s-1",
        )
        assertEquals(MediaRead.NotFound, fallbackFailure)
    }
}
