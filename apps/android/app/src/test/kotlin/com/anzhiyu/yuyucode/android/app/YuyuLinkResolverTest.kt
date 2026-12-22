package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.common.InlineMdNode
import com.anzhiyu.yuyucode.android.ui.common.LinkTapDecision
import com.anzhiyu.yuyucode.android.ui.common.documentBlockIndex
import com.anzhiyu.yuyucode.android.ui.common.parseInlineMarkdown
import com.anzhiyu.yuyucode.android.ui.common.parseMarkdownBlocks
import com.anzhiyu.yuyucode.android.ui.common.routeLinkTap
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class YuyuLinkResolverTest {

    private class FakeHost(
        override val id: String,
        override val name: String,
        override var isOnline: Boolean = true,
        private val artifacts: Set<String> = emptySet(),
        override var sessionIds: Set<String> = emptySet(),
        private val throwOnProbe: Boolean = false,
        override var sessionsPending: Boolean = false,
    ) : YuyuLinkHostHandle {
        var reads = 0
            private set

        override fun readSessions() {
            reads += 1
        }

        /** Gets through to the phone, with its session list still to come. */
        fun connect() {
            isOnline = true
            sessionsPending = true
        }

        /** Its session list reaches the phone. */
        fun list(vararg ids: String) {
            sessionIds = ids.toSet()
            sessionsPending = false
        }

        override suspend fun hasArtifact(artifactId: String): Boolean {
            if (throwOnProbe) throw IllegalStateException("network timeout")
            return artifactId in artifacts
        }
    }

    private fun connecting(id: String, name: String) =
        FakeHost(id, name, isOnline = false, sessionsPending = true)

    /** What a tap on [uri] comes to: the wait for the computers, then where it leads. */
    private suspend fun open(uri: String, vararg hosts: FakeHost): YuyuLinkResolution {
        awaitLinkHosts(YuyuLink.parse(uri), { hosts.toList() })
        return resolveYuyuLink(uri, hosts.toList())
    }

    private fun session(hostId: String, sessionId: String) =
        YuyuLinkResolution.OpenRoute(AppRoute.Session(SessionRef(hostId, sessionId)))

    private fun words(resolution: YuyuLinkResolution): Pair<String, String?> =
        (resolution as YuyuLinkResolution.Notice).let { it.messageKey to it.arg }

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

    @Test
    fun `a session link waits for the list of a computer that has just connected`() = runTest {
        val studio = connecting("studio", "Studio")
        launch {
            delay(1_000L)
            studio.connect()
            delay(1_000L)
            studio.list("sess_old", "sess_new")
        }

        assertEquals(session("studio", "sess_new"), open("kettu://session/sess_new", studio))
    }

    @Test
    fun `a session link waits for the other computers when one connects first`() = runTest {
        val laptop = FakeHost("laptop", "Laptop", sessionIds = setOf("sess_a"))
        val studio = connecting("studio", "Studio")
        launch {
            delay(4_000L)
            studio.connect()
            delay(1_000L)
            studio.list("sess_b")
        }

        assertEquals(session("studio", "sess_b"), open("kettu://session/sess_b", laptop, studio))
    }

    @Test
    fun `a computer that has not answered yet is neither offline nor without the session`() = runTest {
        val laptop = FakeHost("laptop", "Laptop")
        val studio = connecting("studio", "Studio")
        val notYet = "Can't open this session yet. %@ hasn't sent its list."

        assertEquals(notYet to "Studio", words(open("kettu://session/sess_new", studio)))
        assertEquals(notYet to "Studio", words(open("kettu://session/sess_new", laptop, studio)))

        studio.connect()
        assertEquals(notYet to "Studio", words(open("kettu://session/sess_new", laptop, studio)))

        laptop.connect()
        assertEquals(
            "Can't open this session yet. Some computers haven't sent their lists." to null,
            words(open("kettu://session/sess_new", laptop, studio)),
        )
    }

    @Test
    fun `a waiting session link says so once and has a list that did not come read again`() = runTest {
        val laptop = FakeHost("laptop", "Laptop", sessionsPending = true)
        val studio = connecting("studio", "Studio")
        val link = YuyuLink.parse("kettu://session/sess_new")
        var notices = 0

        awaitLinkHosts(link, { listOf(laptop, studio) }) { notices += 1 }
        assertEquals(1, notices)
        assertEquals(1, laptop.reads)
        assertEquals(0, studio.reads)
        val resolution = resolveYuyuLink("kettu://session/sess_new", listOf(laptop, studio))
        assertTrue((resolution as YuyuLinkResolution.Notice).canRetry)

        laptop.list("sess_new")
        awaitLinkHosts(link, { listOf(laptop, studio) }) { notices += 1 }
        assertEquals(1, notices)
    }

    @Test
    fun `a session is only called missing once every computer in reach has sent its list`() = runTest {
        val laptop = FakeHost("laptop", "Laptop", sessionIds = setOf("sess_a"))
        val studio = FakeHost("studio", "Studio", sessionIds = setOf("sess_b"))

        assertEquals(
            "Session not found. It may have been deleted or created on another computer." to null,
            words(open("kettu://session/sess_gone", laptop, studio)),
        )

        studio.isOnline = false
        assertEquals(
            "Session not found on connected computers. It may belong to another computer or have been deleted." to null,
            words(open("kettu://session/sess_gone", laptop, studio)),
        )
        assertEquals(0L, currentTime)

        laptop.isOnline = false
        assertEquals(
            "All computers are offline. Connect a computer to open this session." to null,
            words(open("kettu://session/sess_gone", laptop, studio)),
        )
    }

    @Test
    fun `a session link that names its computer opens there at once`() = runTest {
        val studio = connecting("studio", "Studio")
        assertEquals(session("studio", "sess_new"), open("kettu://session/studio/sess_new", studio))

        studio.connect()
        assertEquals(session("studio", "sess_new"), open("kettu://session/studio/sess_new", studio))

        studio.isOnline = false
        studio.sessionsPending = false
        assertEquals(session("studio", "sess_new"), open("kettu://session/studio/sess_new", studio))
        assertEquals(0L, currentTime)

        assertEquals(
            "Session not found. Its computer is not paired on this device." to null,
            words(open("kettu://session/other/sess_new", studio)),
        )
    }
}
