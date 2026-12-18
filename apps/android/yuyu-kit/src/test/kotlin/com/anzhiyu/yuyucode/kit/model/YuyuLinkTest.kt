package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class YuyuLinkTest {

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
    fun `parses session links, oauth callbacks, and unknown routes with explicit reasons`() {
        assertEquals(
            YuyuLink.OAuthCallback,
            YuyuLink.parse("kettu://callback?code=abc&state=xyz"),
        )
        assertEquals(
            YuyuLink.OAuthCallback,
            YuyuLink.parse("kettu://auth/callback?state=123"),
        )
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
