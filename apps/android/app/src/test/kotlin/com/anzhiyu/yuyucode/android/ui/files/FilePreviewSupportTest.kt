package com.anzhiyu.yuyucode.android.ui.files

import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.CodeChanges
import com.anzhiyu.yuyucode.kit.model.FileContent
import com.anzhiyu.yuyucode.kit.model.FileDiff
import com.anzhiyu.yuyucode.kit.model.GitStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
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

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `file preview renders body before inline diff completes and applies diff once it arrives`() = runTest {
        val coordinator = FilePreviewLoadCoordinator()
        val diffGate = CompletableDeferred<FilePreviewInlineDiff>()
        var loading = true
        var visibleText: String? = null
        var hasGitDiff = false
        var codeChanges = CodeChanges()
        var bodyLoads = 0

        coordinator.launchLoad(
            scope = this,
            targetKey = "host:/repo:src/App.kt",
            silent = false,
            onStart = {
                loading = true
                hasGitDiff = false
                codeChanges = CodeChanges()
            },
            readContent = {
                FileContent.Text(
                    path = "src/App.kt",
                    size = 13,
                    text = "line 1\nline 2",
                    version = "v1",
                    editable = true,
                )
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                bodyLoads += 1
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = { diffGate.await() },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = { loading = false },
        )

        runCurrent()
        assertFalse(loading, "loading must clear as soon as readFile returns, before inline diff finishes")
        assertEquals("line 1\nline 2", visibleText)
        assertFalse(hasGitDiff)
        assertEquals(CodeChanges(), codeChanges)
        assertEquals(1, bodyLoads)

        diffGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(2))))
        runCurrent()
        assertTrue(hasGitDiff)
        assertEquals(CodeChanges(changed = setOf(2)), codeChanges)
        assertEquals(1, bodyLoads)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `silent reload keeps diff markers when text is unchanged and clears them when text changes`() = runTest {
        val coordinator = FilePreviewLoadCoordinator()
        val target = "host:/repo:src/App.kt"
        var visibleText: String? = null
        var hasGitDiff = false
        var codeChanges = CodeChanges()
        val initialMarks = CodeChanges(changed = setOf(1))

        fun runLoad(
            silent: Boolean,
            text: String,
            version: String,
            diffGate: CompletableDeferred<FilePreviewInlineDiff>,
        ) {
            coordinator.launchLoad(
                scope = this,
                targetKey = target,
                silent = silent,
                readContent = {
                    FileContent.Text(path = "src/App.kt", size = text.length, text = text, version = version, editable = true)
                },
                onContentLoaded = { loaded, keepInlineDiff ->
                    visibleText = (loaded as FileContent.Text).text
                    if (!keepInlineDiff) {
                        hasGitDiff = false
                        codeChanges = CodeChanges()
                    }
                },
                fetchInlineDiff = { diffGate.await() },
                onInlineDiffLoaded = { diff ->
                    hasGitDiff = diff.hasGitDiff
                    codeChanges = diff.codeChanges
                },
                onFailure = { error("unexpected failure: $it") },
                onBodyFinished = {},
            )
        }

        // Initial load applies markers for "v1".
        val initialGate = CompletableDeferred(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = initialMarks))
        runLoad(silent = false, text = "v1", version = "h1", diffGate = initialGate)
        runCurrent()
        assertEquals("v1", visibleText)
        assertTrue(hasGitDiff)
        assertEquals(initialMarks, codeChanges)

        // Silent reload with unchanged text preserves existing markers until fresh diff arrives.
        val unchangedGate = CompletableDeferred<FilePreviewInlineDiff>()
        runLoad(silent = true, text = "v1", version = "h1", diffGate = unchangedGate)
        runCurrent()
        assertEquals("v1", visibleText)
        assertTrue(hasGitDiff, "unchanged silent reload should keep previous diff state while refreshing")
        assertEquals(initialMarks, codeChanges)

        unchangedGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = initialMarks))
        runCurrent()

        // Silent reload with changed text clears old markers immediately before new diff arrives.
        val changedGate = CompletableDeferred<FilePreviewInlineDiff>()
        runLoad(silent = true, text = "v2\nadded", version = "h2", diffGate = changedGate)
        runCurrent()
        assertEquals("v2\nadded", visibleText)
        assertFalse(hasGitDiff, "changed silent reload must clear stale markers before new diff arrives")
        assertEquals(CodeChanges(), codeChanges)

        val updatedMarks = CodeChanges(changed = setOf(2))
        changedGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = updatedMarks))
        runCurrent()
        assertTrue(hasGitDiff)
        assertEquals(updatedMarks, codeChanges)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `switching files while diff is in flight stops fallback calls and ignores stale results`() = runTest {
        val coordinator = FilePreviewLoadCoordinator()
        val staleDiffGate = CompletableDeferred<FilePreviewInlineDiff>()
        val freshDiffGate = CompletableDeferred<FilePreviewInlineDiff>()
        var visibleText: String? = null
        var hasGitDiff = false
        var codeChanges = CodeChanges()

        // Open file A: body finishes, inline diff waits (non-cancellable to also verify generation guard).
        coordinator.launchLoad(
            scope = this,
            targetKey = "host:/repo:a.kt",
            silent = false,
            readContent = {
                FileContent.Text(path = "a.kt", size = 6, text = "file A", version = "a1", editable = true)
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = {
                withContext(NonCancellable) { staleDiffGate.await() }
            },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
        )
        runCurrent()
        assertEquals("file A", visibleText)
        assertFalse(hasGitDiff)

        // Switch to file B while file A's diff is still pending.
        coordinator.reset("host:/repo:b.kt")
        coordinator.launchLoad(
            scope = this,
            targetKey = "host:/repo:b.kt",
            silent = false,
            readContent = {
                FileContent.Text(path = "b.kt", size = 6, text = "file B", version = "b1", editable = true)
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = { freshDiffGate.await() },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
        )
        runCurrent()
        assertEquals("file B", visibleText)

        freshDiffGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(5))))
        runCurrent()
        assertEquals(CodeChanges(changed = setOf(5)), codeChanges)

        // Stale file A diff arrives late and must not overwrite file B.
        staleDiffGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(1))))
        runCurrent()
        assertEquals("file B", visibleText)
        assertTrue(hasGitDiff)
        assertEquals(CodeChanges(changed = setOf(5)), codeChanges)

        // Cancelled loadFilePreviewDiff stops before sending follow-up gitStatus/gitChanges RPCs.
        val firstDiffGate = CompletableDeferred<Unit>()
        var statusCalls = 0
        var changesCalls = 0
        val job = launch {
            loadFilePreviewDiff(
                projectRelativePath = "docs/new-large.txt",
                fetchFileDiff = { path, _ ->
                    withContext(NonCancellable) { firstDiffGate.await() }
                    FileDiff(path = path, oldText = null, newText = "new\n")
                },
                fetchGitStatus = {
                    statusCalls += 1
                    null
                },
                fetchGitChanges = {
                    changesCalls += 1
                    emptyList()
                },
            )
        }
        runCurrent()
        job.cancel()
        firstDiffGate.complete(Unit)
        runCurrent()
        assertEquals(0, statusCalls)
        assertEquals(0, changesCalls)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `external update right after save supersedes save reload and keeps only latest result`() = runTest {
        val coordinator = FilePreviewLoadCoordinator()
        val target = "host:/repo:src/App.kt"
        var visibleText: String? = null
        var hasGitDiff = false
        var codeChanges = CodeChanges()

        // Establish initial rendered state ("v1") with diff marks.
        coordinator.launchLoad(
            scope = this,
            targetKey = target,
            silent = false,
            readContent = {
                FileContent.Text(path = "src/App.kt", size = 2, text = "v1", version = "h1", editable = true)
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = { FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(1))) },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
        )
        runCurrent()
        assertEquals(CodeChanges(changed = setOf(1)), codeChanges)

        // Editor saves "v2": clears stale marks immediately and triggers silent reload.
        visibleText = "v2"
        if (!coordinator.keepInlineDiffForText("v2")) {
            hasGitDiff = false
            codeChanges = CodeChanges()
        }
        assertFalse(hasGitDiff)
        assertEquals(CodeChanges(), codeChanges)

        val saveReadGate = CompletableDeferred<FileContent>()
        val saveDiffGate = CompletableDeferred<FilePreviewInlineDiff>()
        coordinator.launchLoad(
            scope = this,
            targetKey = target,
            silent = true,
            readContent = { withContext(NonCancellable) { saveReadGate.await() } },
            onContentLoaded = { loaded, keepInlineDiff ->
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = { withContext(NonCancellable) { saveDiffGate.await() } },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
        )
        runCurrent()

        // External update arrives immediately with "v3".
        val externalDiffGate = CompletableDeferred<FilePreviewInlineDiff>()
        coordinator.launchLoad(
            scope = this,
            targetKey = target,
            silent = true,
            readContent = {
                FileContent.Text(path = "src/App.kt", size = 2, text = "v3", version = "h3", editable = true)
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = { externalDiffGate.await() },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
        )
        runCurrent()
        assertEquals("v3", visibleText)
        assertFalse(hasGitDiff)

        // Late save read & diff complete after the external update and must be ignored.
        saveReadGate.complete(FileContent.Text(path = "src/App.kt", size = 2, text = "v2", version = "h2", editable = true))
        saveDiffGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(2))))
        runCurrent()
        assertEquals("v3", visibleText)
        assertEquals(CodeChanges(), codeChanges)

        // External update's diff finishes and becomes the sole persisted state.
        externalDiffGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(3))))
        runCurrent()
        assertEquals("v3", visibleText)
        assertTrue(hasGitDiff)
        assertEquals(CodeChanges(changed = setOf(3)), codeChanges)
    }

    @Test
    fun `windows subdirectory project normalizes separators and resolves rename oldPath`() = runTest {
        val winSubStatus = GitStatus(
            projectPath = "C:\\repo\\apps\\mobile\\",
            repo = GitStatus.Repository(root = "C:\\repo\\", gitDir = "C:\\repo\\.git"),
            head = GitStatus.Head(branch = "main", oid = "abc"),
        )
        assertEquals("renamed.txt", winSubStatus.projectRelative("apps/mobile/renamed.txt"))
        assertEquals(null, winSubStatus.projectRelative("notes.txt"))

        val winSameRootStatus = GitStatus(
            projectPath = "C:\\repo\\",
            repo = GitStatus.Repository(root = "C:/repo", gitDir = "C:/repo/.git"),
            head = GitStatus.Head(branch = "main", oid = "abc"),
        )
        assertEquals("docs/file.txt", winSameRootStatus.projectRelative("docs/file.txt"))

        val winChanges = listOf(
            ChangedFile(path = "notes.txt", oldPath = "root-old.txt", status = ChangeStatus.RENAMED),
            ChangedFile(
                path = "apps/mobile/renamed.txt",
                oldPath = "apps/legacy/origin.txt",
                status = ChangeStatus.RENAMED,
            ),
        )
        assertEquals(
            FilePreviewDiffTarget(path = "apps/mobile/renamed.txt", oldPath = "apps/legacy/origin.txt"),
            resolveFilePreviewDiffTarget("renamed.txt", winSubStatus, winChanges),
        )
        assertEquals(
            FilePreviewDiffTarget(path = "apps/mobile/notes.txt", oldPath = null),
            resolveFilePreviewDiffTarget("notes.txt", winSubStatus, winChanges),
        )

        val diffCalls = mutableListOf<Pair<String, String?>>()
        val boundedPatch = listOf(
            "diff --git a/apps/legacy/origin.txt b/apps/mobile/renamed.txt",
            "@@ -1,1 +1,1 @@",
            "-old",
            "+new",
        ).joinToString("\n")
        val resolved = loadFilePreviewDiff(
            projectRelativePath = "renamed.txt",
            fetchFileDiff = { path, oldPath ->
                diffCalls += path to oldPath
                if (path == "apps/mobile/renamed.txt" && oldPath == "apps/legacy/origin.txt") {
                    FileDiff(path = path, tooLarge = true, patch = boundedPatch)
                } else {
                    FileDiff(path = path, oldText = null, newText = null)
                }
            },
            fetchGitStatus = { winSubStatus },
            fetchGitChanges = { winChanges },
        )
        assertEquals(
            listOf(
                "renamed.txt" to null,
                "apps/mobile/renamed.txt" to "apps/legacy/origin.txt",
            ),
            diffCalls,
        )
        assertEquals(boundedPatch, resolved?.patch)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `external changes during initial load coalesce into one follow-up reload with matching diff`() = runTest {
        val coordinator = FilePreviewLoadCoordinator()
        val target = "host:/repo:src/App.kt"
        val initialReadGate = CompletableDeferred<FileContent>()
        var loading = true
        var visibleText: String? = null
        var hasGitDiff = false
        var codeChanges = CodeChanges()
        var readCalls = 0
        val diffRequestedFor = mutableListOf<String>()

        fun startLoad(silent: Boolean) {
            coordinator.launchLoad(
                scope = this,
                targetKey = target,
                silent = silent,
                onStart = {
                    if (!silent) {
                        loading = true
                        hasGitDiff = false
                        codeChanges = CodeChanges()
                    }
                },
                readContent = {
                    readCalls += 1
                    if (readCalls == 1) {
                        initialReadGate.await()
                    } else {
                        FileContent.Text(
                            path = "src/App.kt",
                            size = 2,
                            text = "v2",
                            version = "h2",
                            editable = true,
                        )
                    }
                },
                onContentLoaded = { loaded, keepInlineDiff ->
                    visibleText = (loaded as FileContent.Text).text
                    if (!keepInlineDiff) {
                        hasGitDiff = false
                        codeChanges = CodeChanges()
                    }
                },
                fetchInlineDiff = { textContent ->
                    diffRequestedFor += textContent.text
                    val line = if (textContent.text == "v2") 2 else 1
                    FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(line)))
                },
                onInlineDiffLoaded = { diff ->
                    hasGitDiff = diff.hasGitDiff
                    codeChanges = diff.codeChanges
                },
                onFailure = { error("unexpected failure: $it") },
                onBodyFinished = { loading = false },
                canRunPendingExternalReload = { true },
                onPendingExternalReload = { startLoad(silent = true) },
            )
        }

        // Initial load is in flight (v1); three git.changed events arrive and must coalesce to one reload.
        startLoad(silent = false)
        runCurrent()
        assertTrue(loading)
        assertEquals(null, visibleText)

        repeat(3) {
            assertFalse(coordinator.onExternalChange(target, canReloadNow = !loading && visibleText != null))
        }

        initialReadGate.complete(
            FileContent.Text(path = "src/App.kt", size = 2, text = "v1", version = "h1", editable = true),
        )
        runCurrent()

        assertFalse(loading)
        assertEquals(2, readCalls, "three in-flight external changes must coalesce into one follow-up reload")
        assertEquals("v2", visibleText)
        assertEquals(listOf("v2"), diffRequestedFor, "inline diff must run for v2, not stale v1")
        assertTrue(hasGitDiff)
        assertEquals(CodeChanges(changed = setOf(2)), codeChanges)

        // Failed initial load preserves pending external reload until a subsequent retry succeeds.
        val retryTarget = "host:/repo:src/Retry.kt"
        coordinator.reset(retryTarget)
        loading = true
        visibleText = null
        hasGitDiff = false
        codeChanges = CodeChanges()
        var retryReads = 0
        var failures = 0
        val retryDiffRequestedFor = mutableListOf<String>()
        val failGate = CompletableDeferred<FileContent>()

        fun startRetryLoad(silent: Boolean) {
            coordinator.launchLoad(
                scope = this,
                targetKey = retryTarget,
                silent = silent,
                onStart = {
                    if (!silent) {
                        loading = true
                        hasGitDiff = false
                        codeChanges = CodeChanges()
                    }
                },
                readContent = {
                    retryReads += 1
                    when (retryReads) {
                        1 -> failGate.await()
                        2 -> FileContent.Text(path = "src/Retry.kt", size = 2, text = "v1", version = "r1", editable = true)
                        else -> FileContent.Text(path = "src/Retry.kt", size = 2, text = "v2", version = "r2", editable = true)
                    }
                },
                onContentLoaded = { loaded, keepInlineDiff ->
                    visibleText = (loaded as FileContent.Text).text
                    if (!keepInlineDiff) {
                        hasGitDiff = false
                        codeChanges = CodeChanges()
                    }
                },
                fetchInlineDiff = { textContent ->
                    retryDiffRequestedFor += textContent.text
                    FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(4)))
                },
                onInlineDiffLoaded = { diff ->
                    hasGitDiff = diff.hasGitDiff
                    codeChanges = diff.codeChanges
                },
                onFailure = { failures += 1 },
                onBodyFinished = { loading = false },
                canRunPendingExternalReload = { true },
                onPendingExternalReload = { startRetryLoad(silent = true) },
            )
        }

        startRetryLoad(silent = false)
        runCurrent()
        assertFalse(coordinator.onExternalChange(retryTarget, canReloadNow = !loading && visibleText != null))
        failGate.completeExceptionally(IllegalStateException("offline"))
        runCurrent()
        assertFalse(loading)
        assertEquals(1, failures)
        assertEquals(1, retryReads)

        // Retry succeeds and still performs the deferred follow-up reload.
        startRetryLoad(silent = false)
        runCurrent()
        assertFalse(loading)
        assertEquals(3, retryReads)
        assertEquals("v2", visibleText)
        assertEquals(listOf("v2"), retryDiffRequestedFor)
        assertTrue(hasGitDiff)
        assertEquals(CodeChanges(changed = setOf(4)), codeChanges)

        // Switching targets resets pending external reload so a new file does not inherit it.
        val otherTarget = "host:/repo:src/Other.kt"
        assertFalse(coordinator.onExternalChange(retryTarget, canReloadNow = false))
        coordinator.reset(otherTarget)
        var otherReads = 0
        coordinator.launchLoad(
            scope = this,
            targetKey = otherTarget,
            silent = false,
            readContent = {
                otherReads += 1
                FileContent.Text(path = "src/Other.kt", size = 5, text = "other", version = "o1", editable = true)
            },
            onContentLoaded = { _, _ -> },
            fetchInlineDiff = { FilePreviewInlineDiff() },
            onInlineDiffLoaded = {},
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
            canRunPendingExternalReload = { true },
            onPendingExternalReload = { error("pending reload from previous target must be cleared on reset") },
        )
        runCurrent()
        assertEquals(1, otherReads)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `keepInlineDiffForText cancels in-flight diff job when edited text changes`() = runTest {
        val coordinator = FilePreviewLoadCoordinator()
        val target = "host:/repo:src/App.kt"
        val slowDiffGate = CompletableDeferred<FilePreviewInlineDiff>()
        var visibleText: String? = null
        var hasGitDiff = false
        var codeChanges = CodeChanges()

        coordinator.launchLoad(
            scope = this,
            targetKey = target,
            silent = false,
            readContent = {
                FileContent.Text(path = "src/App.kt", size = 2, text = "v1", version = "h1", editable = true)
            },
            onContentLoaded = { loaded, keepInlineDiff ->
                visibleText = (loaded as FileContent.Text).text
                if (!keepInlineDiff) {
                    hasGitDiff = false
                    codeChanges = CodeChanges()
                }
            },
            fetchInlineDiff = {
                withContext(NonCancellable) { slowDiffGate.await() }
            },
            onInlineDiffLoaded = { diff ->
                hasGitDiff = diff.hasGitDiff
                codeChanges = diff.codeChanges
            },
            onFailure = { error("unexpected failure: $it") },
            onBodyFinished = {},
        )
        runCurrent()
        assertEquals("v1", visibleText)
        assertFalse(hasGitDiff)

        // Editor saves "v2" without closing while v1's diff job is still in flight.
        visibleText = "v2"
        if (!coordinator.keepInlineDiffForText("v2")) {
            hasGitDiff = false
            codeChanges = CodeChanges()
        }

        // v1's stale diff completes late and must not paint old markers onto v2.
        slowDiffGate.complete(FilePreviewInlineDiff(hasGitDiff = true, codeChanges = CodeChanges(changed = setOf(1))))
        runCurrent()
        assertEquals("v2", visibleText)
        assertFalse(hasGitDiff)
        assertEquals(CodeChanges(), codeChanges)
    }
}
