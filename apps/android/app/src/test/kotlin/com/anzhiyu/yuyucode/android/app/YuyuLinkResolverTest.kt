package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.common.InlineMdNode
import com.anzhiyu.yuyucode.android.ui.common.LinkTapDecision
import com.anzhiyu.yuyucode.android.ui.common.documentBlockIndex
import com.anzhiyu.yuyucode.android.ui.common.parseInlineMarkdown
import com.anzhiyu.yuyucode.android.ui.common.parseMarkdownBlocks
import com.anzhiyu.yuyucode.android.ui.common.routeLinkTap
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class YuyuLinkResolverTest {

    private class FakeHost(
        override val id: String,
        override val name: String,
        override val isOnline: Boolean = true,
        private val artifacts: Set<String> = emptySet(),
        override val sessionIds: Set<String> = emptySet(),
        private val throwOnProbe: Boolean = false,
    ) : YuyuLinkHostHandle {
        override suspend fun hasArtifact(artifactId: String): Boolean {
            if (throwOnProbe) throw IllegalStateException("network timeout")
            return artifactId in artifacts
        }
    }

    @Test
    fun `message frame links stay on the source computer even when another has the same id`() = runTest {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val message = "[Points (18 frames)](kettu://artifact/$id/frame/rewards)"
        val link = parseInlineMarkdown(message).single() as InlineMdNode.Link
        val tap = routeLinkTap(link.url, projectPath = null) as LinkTapDecision.OpenYuyuUri
        val other = FakeHost("other", "Studio", artifacts = setOf(id))
        suspend fun resolve(source: FakeHost) = resolveYuyuLink(
            rawUri = tap.uri,
            hosts = listOf(other, source),
            preferredHostId = source.id,
            hostFilter = other.id,
        )

        assertEquals(
            YuyuLinkResolution.OpenRoute(AppRoute.Artifact("source", id, initialPlace = "frame/rewards")),
            resolve(FakeHost("source", "Laptop", artifacts = setOf(id))),
        )
        assertEquals(
            YuyuLinkResolution.Notice("%@ is offline. Connect to open this artifact.", "Laptop"),
            resolve(FakeHost("source", "Laptop", isOnline = false)),
        )
        assertEquals(
            YuyuLinkResolution.Notice(
                "Artifact not found on %@. It may have been deleted or created on another computer.",
                "Laptop",
            ),
            resolve(FakeHost("source", "Laptop")),
        )
    }

    @Test
    fun `frame names containing callback are artifact links`() = runTest {
        val host = FakeHost("source", "Laptop", artifacts = setOf("art-demo"))
        assertEquals(
            YuyuLinkResolution.OpenRoute(AppRoute.Artifact("source", "art-demo", initialPlace = "frame/auth-callback")),
            resolveYuyuLink("kettu://artifact/art-demo/frame/auth-callback", listOf(host), preferredHostId = host.id),
        )
    }

    @Test
    fun `document links resolve repeated headings and moved paragraphs in their own section`() {
        val blocks = parseMarkdownBlocks("# Points\n\nSummary\n\n## Points\n\nNew text\n\nEarlier text\n\n# End")
        val section = YuyuLink.Artifact.Place.Section("points-1", 1, "earlier-text")
        assertEquals(4, documentBlockIndex(blocks, section))
        assertEquals(3, documentBlockIndex(blocks, section.copy(paragraphSlug = "renamed")))
        assertEquals(2, documentBlockIndex(blocks, section.copy(paragraphNumber = 5, paragraphSlug = null)))
    }

    @Test
    fun `opens artifact directly on preferred host with sub-location preserved`() = runTest {
        val artId = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val hostA = FakeHost("h-a", "Work Mac", artifacts = setOf(artId))
        val hostB = FakeHost("h-b", "Studio Linux", artifacts = setOf(artId))

        val res = resolveYuyuLink(
            rawUri = "kettu://artifact/$artId/slide/3-metrics",
            hosts = listOf(hostA, hostB),
            preferredHostId = "h-a",
        )

        assertEquals(
            YuyuLinkResolution.OpenRoute(
                route = AppRoute.Artifact(
                    hostId = "h-a",
                    artifactId = artId,
                    initialPlace = "slide/3-metrics",
                ),
            ),
            res,
        )
    }

    @Test
    fun `external artifact links can open on a computer outside the current filter`() = runTest {
        val artId = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val hostA = FakeHost("h-a", "Work Mac", artifacts = emptySet())
        val hostB = FakeHost("h-b", "Dev Container", artifacts = setOf(artId))

        val res = resolveYuyuLink(
            rawUri = "kettu://artifact/$artId",
            hosts = listOf(hostA, hostB),
            hostFilter = "h-a",
        )

        assertEquals(
            YuyuLinkResolution.OpenRoute(
                route = AppRoute.Artifact(hostId = "h-b", artifactId = artId),
                noticeKey = "Opened artifact from %@",
                noticeArg = "Dev Container",
            ),
            res,
        )
    }

    @Test
    fun `reports readable error when artifact id does not exist on online hosts`() = runTest {
        val missing = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val singleHost = FakeHost("h-a", "Work Mac", artifacts = emptySet())

        assertEquals(
            YuyuLinkResolution.Notice(
                messageKey = "Artifact not found on %@. It may have been deleted or created on another computer.",
                arg = "Work Mac",
            ),
            resolveYuyuLink(
                rawUri = "kettu://artifact/$missing",
                hosts = listOf(singleHost),
                preferredHostId = "h-a",
            ),
        )

        val secondHost = FakeHost("h-b", "Linux Box", artifacts = emptySet())
        assertEquals(
            YuyuLinkResolution.Notice(
                "Artifact not found. It may have been deleted or created on another computer.",
            ),
            resolveYuyuLink(
                rawUri = "kettu://artifact/$missing",
                hosts = listOf(singleHost, secondHost),
                hostFilter = "h-a",
            ),
        )
    }

    @Test
    fun `distinguishes offline preferred host, partial offline hosts, and no paired computers`() = runTest {
        val artId = "art_01M8YG41KWYR99RSENN8EMKZHW"

        assertEquals(
            YuyuLinkResolution.Notice("No computer connected. Pair a computer first to open this artifact."),
            resolveYuyuLink(rawUri = "kettu://artifact/$artId", hosts = emptyList()),
        )

        val offlinePreferred = FakeHost("h-a", "Home Mac", isOnline = false)
        val onlineOther = FakeHost("h-b", "Office PC", isOnline = true)
        assertEquals(
            YuyuLinkResolution.Notice("%@ is offline. Connect to open this artifact.", "Home Mac"),
            resolveYuyuLink(
                rawUri = "kettu://artifact/$artId",
                hosts = listOf(offlinePreferred, onlineOther),
                preferredHostId = "h-a",
            ),
        )

        // External launch when preferred is not set, one online misses and one is offline.
        assertEquals(
            YuyuLinkResolution.Notice("Artifact not found on connected computers. Some computers are offline."),
            resolveYuyuLink(
                rawUri = "kettu://artifact/$artId",
                hosts = listOf(offlinePreferred, onlineOther),
                preferredHostId = null,
            ),
        )

        // All computers offline.
        assertEquals(
            YuyuLinkResolution.Notice("All computers are offline. Connect a computer to open this artifact."),
            resolveYuyuLink(
                rawUri = "kettu://artifact/$artId",
                hosts = listOf(offlinePreferred),
                preferredHostId = null,
            ),
        )
    }

    @Test
    fun `handles invalid kettu paths, oauth callbacks, and session links explicitly`() = runTest {
        val hostA = FakeHost("h-a", "Mac", sessionIds = setOf("sess_1"))
        val hostB = FakeHost("h-b", "Linux", sessionIds = setOf("sess_2"))

        assertEquals(
            YuyuLinkResolution.OAuth("kettu://callback?code=123"),
            resolveYuyuLink("kettu://callback?code=123", hosts = listOf(hostA)),
        )
        assertEquals(
            YuyuLinkResolution.Notice("Invalid artifact link."),
            resolveYuyuLink("kettu://artifact/", hosts = listOf(hostA)),
        )
        assertEquals(
            YuyuLinkResolution.Notice("Unsupported Kettu link."),
            resolveYuyuLink("kettu://unknown/path", hosts = listOf(hostA)),
        )
        assertEquals(
            YuyuLinkResolution.OpenRoute(
                route = AppRoute.Session(SessionRef("h-b", "sess_2")),
                noticeKey = "Opened session from %@",
                noticeArg = "Linux",
            ),
            resolveYuyuLink(
                rawUri = "kettu://session/sess_2",
                hosts = listOf(hostA, hostB),
                preferredHostId = "h-a",
            ),
        )
    }
}
