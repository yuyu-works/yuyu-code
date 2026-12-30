package com.anzhiyu.yuyucode.android.ui.files

import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.FileDiff
import com.anzhiyu.yuyucode.kit.model.GitStatus
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class FilePreviewSupportTest {

    @Test
    fun `sandboxed HTML preview places CSP outside leading HTML comments and before page scripts`() {
        val raw = "<!-- <head> -->\n<html><head><script>console.log(1)</script></head><body>hi</body></html>"
        val doc = buildSandboxedHtmlPreviewDocument(raw)
        val commentEnd = doc.indexOf("-->")
        val cspIndex = doc.indexOf("Content-Security-Policy")
        val pageScriptIndex = doc.indexOf("console.log(1)")
        assertTrue(commentEnd >= 0)
        assertTrue(cspIndex > commentEnd, "CSP meta must not be placed inside a leading HTML comment")
        assertTrue(cspIndex < pageScriptIndex, "CSP meta must appear before page scripts")
        assertTrue(doc.contains("RTCPeerConnection"))
        assertTrue(doc.indexOf("RTCPeerConnection") < pageScriptIndex)

        val leadingScript = "<script>window.x=1</script><head></head><body>hi</body>"
        val wrapped = buildSandboxedHtmlPreviewDocument(leadingScript)
        assertTrue(wrapped.startsWith("<!doctype html><html><head>"))
        assertTrue(wrapped.indexOf("Content-Security-Policy") < wrapped.indexOf("window.x=1"))
    }

    @Test
    fun `file preview main document matching and response headers enforce header-level CSP`() {
        val baseUrl = buildFilePreviewBaseUrl("docs/demo.html")
        assertTrue(isFilePreviewMainDocumentRequest("docs/demo.html", baseUrl))
        assertFalse(isFilePreviewMainDocumentRequest("docs/demo.html", "https://$FILE_PREVIEW_SANDBOX_HOST/_kettu_file/docs/other.html"))
        assertFalse(isFilePreviewMainDocumentRequest("docs/demo.html", "https://example.com/docs/demo.html"))

        assertTrue(isFilePreviewSvgDocumentRequest(FILE_PREVIEW_SVG_SANDBOX_URL))
        assertFalse(isFilePreviewSvgDocumentRequest("https://example.com/preview.html"))

        val htmlHeaders = filePreviewDocumentHeaders(isSvg = false)
        assertEquals(FILE_PREVIEW_HTML_CSP, htmlHeaders["Content-Security-Policy"])
        assertEquals("nosniff", htmlHeaders["X-Content-Type-Options"])
        assertEquals("no-referrer", htmlHeaders["Referrer-Policy"])
        assertTrue(htmlHeaders["Permissions-Policy"].orEmpty().contains("camera=()"))

        val svgHeaders = filePreviewDocumentHeaders(isSvg = true)
        assertEquals(FILE_PREVIEW_SVG_CSP, svgHeaders["Content-Security-Policy"])
    }

    @Test
    fun `subresource classification allows same-directory assets and blocks parent escape or network`() {
        val cssUrl = "https://$FILE_PREVIEW_SANDBOX_HOST/_kettu_file/docs/styles/app.css"
        assertEquals(
            PreviewSubresourceDecision.ServeProjectFile("docs/styles/app.css", "text/css", isMedia = false),
            classifyPreviewSubresource("docs/index.html", cssUrl),
        )
        assertEquals(
            PreviewSubresourceDecision.Block,
            classifyPreviewSubresource("docs/index.html", "https://$FILE_PREVIEW_SANDBOX_HOST/_kettu_file/secret.js"),
        )
        assertEquals(
            PreviewSubresourceDecision.Block,
            classifyPreviewSubresource("docs/index.html", "https://example.com/app.css"),
        )
        assertEquals(
            PreviewSubresourceDecision.PassThrough,
            classifyPreviewSubresource("docs/index.html", "data:image/png;base64,AAAA"),
        )
    }

    @Test
    fun `file preview diff target resolves rename oldPath for root and subdirectory projects`() {
        val rootStatus = GitStatus(
            projectPath = "/repo",
            repo = GitStatus.Repository(root = "/repo", gitDir = "/repo/.git"),
            head = GitStatus.Head(branch = "main", oid = "abc"),
        )
        val rootChanges = listOf(
            ChangedFile(path = "docs/new-large.txt", oldPath = "docs/old-large.txt", status = ChangeStatus.RENAMED),
        )
        assertEquals(
            FilePreviewDiffTarget(path = "docs/new-large.txt", oldPath = "docs/old-large.txt"),
            resolveFilePreviewDiffTarget("docs/new-large.txt", rootStatus, rootChanges),
        )

        val subStatus = GitStatus(
            projectPath = "/repo/apps/mobile",
            repo = GitStatus.Repository(root = "/repo", gitDir = "/repo/.git"),
            head = GitStatus.Head(branch = "main", oid = "abc"),
        )
        val subChanges = listOf(
            ChangedFile(path = "notes.txt", oldPath = "root-old.txt", status = ChangeStatus.RENAMED),
            ChangedFile(path = "apps/mobile/renamed.txt", oldPath = "apps/legacy/origin.txt", status = ChangeStatus.RENAMED),
        )
        assertEquals(
            FilePreviewDiffTarget(path = "apps/mobile/renamed.txt", oldPath = "apps/legacy/origin.txt"),
            resolveFilePreviewDiffTarget("renamed.txt", subStatus, subChanges),
        )
        // Same-named file at repo root must not collide with an unchanged file inside the project subdirectory.
        assertEquals(
            FilePreviewDiffTarget(path = "apps/mobile/notes.txt", oldPath = null),
            resolveFilePreviewDiffTarget("notes.txt", subStatus, subChanges),
        )
    }

    @Test
    fun `file preview diff skips gitStatus and gitChanges on common paths`() = runTest {
        val boundedPatch = listOf(
            "diff --git a/src/App.kt b/src/App.kt",
            "--- a/src/App.kt",
            "+++ b/src/App.kt",
            "@@ -1,1 +1,1 @@",
            "-old",
            "+new",
        ).joinToString("\n")
        val commonResponses = listOf<FileDiff?>(
            FileDiff(path = "src/App.kt", oldText = "same\n", newText = "same\n"),
            FileDiff(path = "src/App.kt", oldText = "before\n", newText = "after\n"),
            FileDiff(path = "src/App.kt", tooLarge = true, patch = boundedPatch),
            FileDiff(path = "src/App.kt", tooLarge = true, tooLargeReason = "diff-too-large"),
            FileDiff(path = "src/App.kt", tooLarge = true, tooLargeReason = "long-lines"),
            null,
        )
        for (expected in commonResponses) {
            val diffCalls = mutableListOf<Pair<String, String?>>()
            var statusCalls = 0
            var changesCalls = 0
            val result = loadFilePreviewDiff(
                projectRelativePath = "src/App.kt",
                fetchFileDiff = { path, oldPath ->
                    diffCalls += path to oldPath
                    expected
                },
                fetchGitStatus = {
                    statusCalls += 1
                    error("gitStatus must not be called on the common path")
                },
                fetchGitChanges = {
                    changesCalls += 1
                    error("gitChanges must not be called on the common path")
                },
            )
            assertEquals(expected, result)
            assertEquals(listOf("src/App.kt" to null), diffCalls)
            assertEquals(0, statusCalls)
            assertEquals(0, changesCalls)
        }
    }

    @Test
    fun `file preview diff resolves oldPath for renamed large files and avoids redundant retry for new files`() = runTest {
        val boundedPatch = listOf(
            "diff --git a/docs/old-large.txt b/docs/new-large.txt",
            "--- a/docs/old-large.txt",
            "+++ b/docs/new-large.txt",
            "@@ -1,1 +1,1 @@",
            "-before",
            "+after",
        ).joinToString("\n")
        val rootStatus = GitStatus(
            projectPath = "/repo",
            repo = GitStatus.Repository(root = "/repo", gitDir = "/repo/.git"),
            head = GitStatus.Head(branch = "main", oid = "abc"),
        )
        val rootChanges = listOf(
            ChangedFile(path = "docs/new-large.txt", oldPath = "docs/old-large.txt", status = ChangeStatus.RENAMED),
        )
        val renamedCalls = mutableListOf<Pair<String, String?>>()
        var statusCalls = 0
        var changesCalls = 0
        val renamedDiff = loadFilePreviewDiff(
            projectRelativePath = "docs/new-large.txt",
            fetchFileDiff = { path, oldPath ->
                renamedCalls += path to oldPath
                if (oldPath == "docs/old-large.txt") {
                    FileDiff(path = path, tooLarge = true, patch = boundedPatch)
                } else {
                    FileDiff(path = path, tooLarge = true)
                }
            },
            fetchGitStatus = {
                statusCalls += 1
                rootStatus
            },
            fetchGitChanges = {
                changesCalls += 1
                rootChanges
            },
        )
        assertEquals(
            listOf(
                "docs/new-large.txt" to null,
                "docs/new-large.txt" to "docs/old-large.txt",
            ),
            renamedCalls,
        )
        assertEquals(1, statusCalls)
        assertEquals(1, changesCalls)
        assertEquals(boundedPatch, renamedDiff?.patch)

        // Subdirectory project file missing at repo root resolves repo-relative path and rename oldPath.
        val subStatus = GitStatus(
            projectPath = "/repo/apps/mobile",
            repo = GitStatus.Repository(root = "/repo", gitDir = "/repo/.git"),
            head = GitStatus.Head(branch = "main", oid = "abc"),
        )
        val subChanges = listOf(
            ChangedFile(
                path = "apps/mobile/renamed.txt",
                oldPath = "apps/legacy/origin.txt",
                status = ChangeStatus.RENAMED,
            ),
        )
        val subCalls = mutableListOf<Pair<String, String?>>()
        val subDiff = loadFilePreviewDiff(
            projectRelativePath = "renamed.txt",
            fetchFileDiff = { path, oldPath ->
                subCalls += path to oldPath
                if (path == "apps/mobile/renamed.txt" && oldPath == "apps/legacy/origin.txt") {
                    FileDiff(path = path, tooLarge = true, patch = boundedPatch)
                } else {
                    FileDiff(path = path, oldText = null, newText = null)
                }
            },
            fetchGitStatus = { subStatus },
            fetchGitChanges = { subChanges },
        )
        assertEquals(
            listOf(
                "renamed.txt" to null,
                "apps/mobile/renamed.txt" to "apps/legacy/origin.txt",
            ),
            subCalls,
        )
        assertEquals(boundedPatch, subDiff?.patch)

        // Newly added file resolves to the same target and must not trigger a second fileDiff.
        val addedCalls = mutableListOf<Pair<String, String?>>()
        val addedInitial = FileDiff(path = "new-file.txt", oldText = null, newText = "hello\n")
        val addedDiff = loadFilePreviewDiff(
            projectRelativePath = "new-file.txt",
            fetchFileDiff = { path, oldPath ->
                addedCalls += path to oldPath
                addedInitial
            },
            fetchGitStatus = { rootStatus },
            fetchGitChanges = {
                listOf(ChangedFile(path = "new-file.txt", status = ChangeStatus.UNTRACKED))
            },
        )
        assertEquals(listOf("new-file.txt" to null), addedCalls)
        assertEquals(addedInitial, addedDiff)
    }
}
