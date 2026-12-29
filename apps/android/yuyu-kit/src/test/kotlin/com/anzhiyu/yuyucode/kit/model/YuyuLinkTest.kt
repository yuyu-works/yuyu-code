package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class YuyuLinkTest {

    @Test
    fun `marketplace decodes once after splitting and cannot invoke actions or OAuth`() {
        val prefix = "yuyu://marketplace/"
        for (path in listOf("@alex/weekly-report", "%40alex/weekly%2Dreport", "@%41lex/weekly-repor%74")) {
            assertEquals(YuyuLink.Marketplace("alex", "weekly-report"), YuyuLink.parse(prefix + path))
        }
        assertEquals(YuyuLink.Marketplace("alex", "callback"), YuyuLink.parse(prefix + "@alex/callback"))
        val paths = listOf(
            "", "@alex", "alex/report", "@alex/report/", "@alex//report", "@-alex/report", "@alex/report-",
            "@alex/" + "x".repeat(33), "%2540alex/report", "@alex/report%", "@alex/%FF",
            "@alex/%E2%84%AA", "@alex/%2e%2e", "@alex/%2e%2e/@other/report", "@alex/a%2Fb", "@alex%2Freport",
            "@alex/report%00", "@alex/report%3Finstall=1", "@alex/report?enable=1", "@alex/report#install",
            "@alex/report?code=private", "@alex/report/install",
        )
        val bad = paths.map { prefix + it } + listOf(
            "yuyu://marketplace", "yuyu://user@marketplace/@alex/report", "yuyu://marketplace:80/@alex/report",
        )
        for (uri in bad) {
            assertTrue(YuyuLink.isMarketplaceUri(uri))
            assertEquals(YuyuLink.Invalid("", YuyuLink.InvalidReason.INVALID_MARKETPLACE_LINK), YuyuLink.parse(uri))
        }
        assertFalse(YuyuLink.isMarketplaceUri("yuyu://marketplace.dev/@alex/report"))
        assertFalse(YuyuLink.isMarketplaceUri("https://marketplace/@alex/report"))
    }


    @Test
    fun `detects kettu scheme case-insensitively and rejects control chars or other schemes`() {
        assertTrue(YuyuLink.isYuyuUri("kettu://artifact/art_01M8YG41KWYR99RSENN8EMKZHW"))
        assertTrue(YuyuLink.isYuyuUri("  KETTU://artifact/art_01M8YG41KWYR99RSENN8EMKZHW  "))
        assertTrue(YuyuLink.isYuyuUri("kettu://"))
        assertFalse(YuyuLink.isYuyuUri("https://kettu.sh"))
        assertFalse(YuyuLink.isYuyuUri("file:///tmp/a.html"))
        assertFalse(YuyuLink.isYuyuUri("kettu://artifact/art_1\nmalicious"))
        assertNull(YuyuLink.parse("https://kettu.sh/artifact/1"))
    }

    @Test
    fun `parses artifact root links and all supported sub-locations`() {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"

        assertEquals(
            YuyuLink.Artifact(id, null),
            YuyuLink.parse("kettu://artifact/$id"),
        )
        assertEquals(
            YuyuLink.Artifact(id, null),
            YuyuLink.parse("kettu://artifact/$id/"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Page("page_main")),
            YuyuLink.parse("kettu://artifact/$id/page/page_main"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Frame("frame-2")),
            YuyuLink.parse("kettu://artifact/$id/frame/frame-2"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.File("reports/q4 summary.html")),
            YuyuLink.parse("kettu://artifact/$id/file/reports/q4%20summary.html"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Section("overview")),
            YuyuLink.parse("kettu://artifact/$id/section/overview"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Section("overview", 3, "key-metrics")),
            YuyuLink.parse("kettu://artifact/$id/section/overview/3-key-metrics"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Slide(4, "the-road-ahead")),
            YuyuLink.parse("kettu://artifact/$id/slide/4-the-road-ahead"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Slide(2, null)),
            YuyuLink.parse("kettu://artifact/$id/slide/2"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Range("Q4 Revenue", "B2:D10")),
            YuyuLink.parse("kettu://artifact/$id/range/Q4%20Revenue/B2:D10"),
        )
    }

    @Test
    fun `opens the same content from a link in the app's own scheme`() {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"
        for (path in listOf("artifact/$id", "artifact/$id/frame/hero", "artifact/$id/section/overview/3-key-metrics", "session/sess_123")) {
            assertTrue(YuyuLink.isYuyuUri("yuyu://$path"))
            assertEquals(YuyuLink.parse("kettu://$path"), YuyuLink.parse("yuyu://$path"))
            assertEquals(YuyuLink.parse("kettu://$path"), YuyuLink.parse(" YUYU://$path "))
        }
        assertEquals(
            YuyuLink.InvalidReason.INVALID_ARTIFACT_PLACE,
            (YuyuLink.parse("yuyu://artifact/$id/unknown/foo") as YuyuLink.Invalid).reason,
        )
        assertTrue(YuyuLink.isYuyuUri("yuyu://request/req-fb4e94798588"))
        assertEquals(
            (YuyuLink.parse("kettu://request/req-fb4e94798588") as YuyuLink.Invalid).reason,
            (YuyuLink.parse("yuyu://request/req-fb4e94798588") as YuyuLink.Invalid).reason,
        )
    }

    @Test
    fun `leaves pairing and sign-in links in a reply alone`() {
        for (link in listOf("yuyu://pairing#code", "yuyu://callback?code=a", "yuyu://provider/import?preset=x", "yuyu://")) {
            assertFalse(YuyuLink.isYuyuUri(link))
            assertNull(YuyuLink.parse(link))
        }
    }

    @Test
    fun `ends an artifact's address where the sentence goes on`() {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"
        for (scheme in listOf("kettu", "yuyu")) {
            for (path in listOf("", "/frame/hero", "/section/%E6%A6%82%E8%BF%B0", "/range/Q3%20(draft)/B2:D10")) {
                val address = "$scheme://artifact/$id$path"
                for (after in listOf("", "。", "，再看", ".", ")", "** ", "`", "看")) {
                    assertEquals(2 + address.length, YuyuLink.artifactAddressEnd("见 $address$after", 2), address + after)
                }
            }
            assertNull(YuyuLink.artifactAddressEnd("$scheme://artifact/$id/unknown/foo", 0))
            assertNull(YuyuLink.artifactAddressEnd("$scheme://artifact/", 0))
            assertNull(YuyuLink.artifactAddressEnd("$scheme://session/sess_123", 0))
        }
    }

    @Test
    fun `rejects malformed artifact IDs, traversal file paths, and non-HTML artifact file places`() {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"

        assertEquals(
            YuyuLink.Invalid("kettu://artifact/", YuyuLink.InvalidReason.INVALID_ARTIFACT_ID),
            YuyuLink.parse("kettu://artifact/"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://artifact/..%2Fetc", YuyuLink.InvalidReason.INVALID_ARTIFACT_ID),
            YuyuLink.parse("kettu://artifact/..%2Fetc"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://artifact/$id/file/../../etc/passwd.html", YuyuLink.InvalidReason.INVALID_ARTIFACT_PLACE),
            YuyuLink.parse("kettu://artifact/$id/file/../../etc/passwd.html"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://artifact/$id/file/secret.js", YuyuLink.InvalidReason.INVALID_ARTIFACT_PLACE),
            YuyuLink.parse("kettu://artifact/$id/file/secret.js"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://artifact/$id/unknown/foo", YuyuLink.InvalidReason.INVALID_ARTIFACT_PLACE),
            YuyuLink.parse("kettu://artifact/$id/unknown/foo"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://artifact/$id/slide/0", YuyuLink.InvalidReason.INVALID_ARTIFACT_PLACE),
            YuyuLink.parse("kettu://artifact/$id/slide/0"),
        )
    }

    @Test
    fun `parses artifact, session, and provider links containing callback or code without misrouting`() {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"

        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.Section("oauth-callback-handling")),
            YuyuLink.parse("kettu://artifact/$id/section/oauth-callback-handling"),
        )
        assertEquals(
            YuyuLink.Artifact(id, YuyuLink.Artifact.Place.File("docs/callback.html")),
            YuyuLink.parse("kettu://artifact/$id/file/docs/callback.html"),
        )
        assertEquals(
            YuyuLink.Artifact(id, null),
            YuyuLink.parse("kettu://artifact/$id?code=1"),
        )
        assertEquals(
            YuyuLink.Session(sessionId = "callback-debug-1", hostId = null),
            YuyuLink.parse("kettu://session/callback-debug-1"),
        )
        assertEquals(
            YuyuLink.Session(sessionId = "sess_1", hostId = null),
            YuyuLink.parse("kettu://session/sess_1?code=abc"),
        )
        val provider = YuyuLink.parse("kettu://provider/import?preset=deepseek&name=callback")
        assertTrue(provider is YuyuLink.ProviderImport)
        assertEquals(
            YuyuLink.Invalid("kettu://callback?code=abc&state=xyz", YuyuLink.InvalidReason.UNKNOWN_ROUTE),
            YuyuLink.parse("kettu://callback?code=abc&state=xyz"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://auth/callback?state=123", YuyuLink.InvalidReason.UNKNOWN_ROUTE),
            YuyuLink.parse("kettu://auth/callback?state=123"),
        )
    }

    @Test
    fun `parses session links and unknown routes with explicit reasons`() {
        assertEquals(
            YuyuLink.Session(sessionId = "sess_123", hostId = null),
            YuyuLink.parse("kettu://session/sess_123"),
        )
        assertEquals(
            YuyuLink.Session(sessionId = "sess_123", hostId = "host-1"),
            YuyuLink.parse("kettu://session/host-1/sess_123"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://session/", YuyuLink.InvalidReason.INVALID_SESSION_ID),
            YuyuLink.parse("kettu://session/"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://settings/theme", YuyuLink.InvalidReason.UNKNOWN_ROUTE),
            YuyuLink.parse("kettu://settings/theme"),
        )
        assertEquals(
            YuyuLink.Invalid("kettu://", YuyuLink.InvalidReason.UNKNOWN_ROUTE),
            YuyuLink.parse("kettu://"),
        )
    }

    @Test
    fun `round-trips artifact places and resolves slides by slug or number`() {
        val places = listOf(
            YuyuLink.Artifact.Place.Page("p1"),
            YuyuLink.Artifact.Place.Frame("f2"),
            YuyuLink.Artifact.Place.File("nested/report page.html"),
            YuyuLink.Artifact.Place.Section("summary", 2, "first-words"),
            YuyuLink.Artifact.Place.Slide(3, "road-ahead"),
            YuyuLink.Artifact.Place.Range("Sheet 1", "A1:C5"),
        )
        for (place in places) {
            assertEquals(place, YuyuLink.parseArtifactPlace(place.toPathString()))
        }

        val slides = listOf(
            Slide(Slide.Layout.Title("Intro")),
            Slide(Slide.Layout.Section("The Road Ahead")),
            Slide(Slide.Layout.Bullets("Metrics", emptyList())),
            Slide(Slide.Layout.Section("The Road Ahead")),
        )
        assertEquals(1, YuyuLink.resolveSlideIndex(slides, YuyuLink.Artifact.Place.Slide(2, "the-road-ahead")))
        assertEquals(3, YuyuLink.resolveSlideIndex(slides, YuyuLink.Artifact.Place.Slide(4, "the-road-ahead")))
        assertEquals(2, YuyuLink.resolveSlideIndex(slides, YuyuLink.Artifact.Place.Slide(3, "renamed-title")))
    }
}
