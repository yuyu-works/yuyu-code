package com.anzhiyu.yuyucode.android.app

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
    fun `opens artifact found on another online computer and reports cross-host notice`() = runTest {
        val artId = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val hostA = FakeHost("h-a", "Work Mac", artifacts = emptySet())
        val hostB = FakeHost("h-b", "Dev Container", artifacts = setOf(artId))

        val res = resolveYuyuLink(
            rawUri = "kettu://artifact/$artId",
            hosts = listOf(hostA, hostB),
            preferredHostId = "h-a",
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
                preferredHostId = "h-a",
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
