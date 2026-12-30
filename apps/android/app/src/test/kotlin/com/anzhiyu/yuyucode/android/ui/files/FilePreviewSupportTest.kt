package com.anzhiyu.yuyucode.android.ui.files

import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.GitStatus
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
}
