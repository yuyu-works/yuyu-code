package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.common.InlineMdNode
import com.anzhiyu.yuyucode.android.ui.common.LinkTapDecision
import com.anzhiyu.yuyucode.android.ui.common.MdBlock
import com.anzhiyu.yuyucode.android.ui.common.documentBlockIndex
import com.anzhiyu.yuyucode.android.ui.common.linkText
import com.anzhiyu.yuyucode.android.ui.common.parseInlineMarkdown
import com.anzhiyu.yuyucode.android.ui.common.parseMarkdownBlocks
import com.anzhiyu.yuyucode.android.ui.common.parsePlainTextLinks
import com.anzhiyu.yuyucode.android.ui.common.routeLinkTap
import com.anzhiyu.yuyucode.kit.client.MarketplaceLinkResult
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
        private val answers: Boolean = true,
        private val answersAfterMs: Long = 0L,
        override var isConnecting: Boolean = false,
        override var sessionsPending: Boolean = isConnecting,
    ) : YuyuLinkHostHandle {
        var reads = 0
            private set

        /** How often it was asked for an artifact. */
        var asked = 0
            private set

        private var isGivenUp = false
        override val isOffline: Boolean get() = !isOnline && !isConnecting && !isGivenUp

        override fun readSessions() {
            reads += 1
        }

        /** Gets through to the phone, with its session list still to come. */
        fun connect() {
            isOnline = true
            isConnecting = false
            sessionsPending = true
        }

        fun drop() {
            isOnline = false
            isConnecting = true
        }

        /** A relay says that it is not there. */
        fun goOffline() {
            isOnline = false
            isConnecting = false
            sessionsPending = false
        }

        /** It could not be reached, and nothing says why. */
        fun giveUp() {
            goOffline()
            isGivenUp = true
        }

        /** Its session list reaches the phone. */
        fun list(vararg ids: String) {
            sessionIds = ids.toSet()
            sessionsPending = false
        }

        val listings = mutableListOf<String>()

        override suspend fun lookupListing(link: YuyuLink.Marketplace): MarketplaceLinkResult {
            listings.add(link.address)
            check(isOnline && answers)
            return if (link.slug == "report") MarketplaceLinkResult.Found("abcdefgh23") else MarketplaceLinkResult.Gone
        }

        override suspend fun hasArtifact(artifactId: String): Boolean {
            asked += 1
            delay(answersAfterMs)
            check(answers && isOnline) { "network timeout" }
            return artifactId in artifacts
        }
    }

    private fun connecting(id: String, name: String, vararg artifacts: String) =
        FakeHost(id, name, isOnline = false, isConnecting = true, artifacts = artifacts.toSet())

    /** What a tap on [uri] comes to, on the page of computer [on] if any: the wait, then where it leads. */
    private suspend fun open(uri: String, vararg hosts: FakeHost, on: String? = null): YuyuLinkResolution {
        awaitLinkHosts(YuyuLink.parse(uri), { hosts.toList() })
        return resolveYuyuLink(uri, { hosts.toList() }, preferredHostId = on)
    }

    private suspend fun resolveYuyuLink(
        rawUri: String,
        hosts: List<YuyuLinkHostHandle>,
        preferredHostId: String? = null,
        hostFilter: String? = null,
    ): YuyuLinkResolution = resolveYuyuLink(rawUri, { hosts }, preferredHostId, hostFilter)

    private val art = "art_01M8YG41KWYR99RSENN8EMKZHW"
    private val artLink = "kettu://artifact/$art"
    private val providerLink = "kettu://provider/import?preset=deepseek"

    private fun artifact(hostId: String) = YuyuLinkResolution.OpenRoute(AppRoute.Artifact(hostId, art))

    private fun session(hostId: String, sessionId: String) =
        YuyuLinkResolution.OpenRoute(AppRoute.Session(SessionRef(hostId, sessionId)))

    private fun words(resolution: YuyuLinkResolution): Pair<String, String?> =
        (resolution as YuyuLinkResolution.Notice).let { it.messageKey to it.arg }

    @Test
    fun `marketplace waits for startup then opens the public item on the chosen computer`() = runTest {
        val host = FakeHost("laptop", "Laptop", isOnline = false, isConnecting = true)
        val uri = "yuyu://marketplace/%40alex/rep%6Frt"
        val computers = mutableListOf<FakeHost>()
        launch {
            delay(200)
            computers += host
            delay(200)
            host.connect()
        }
        awaitLinkHosts(YuyuLink.parse(uri), { computers }, hostsInitialized = { computers.isNotEmpty() })
        assertTrue(host.isOnline)
        val expected = YuyuLinkResolution.OpenRoute(AppRoute.MarketItem(host.id, "community", "abcdefgh23"))
        assertEquals(expected, resolveYuyuLink(uri, computers))
        val other = FakeHost("other", "Other")
        assertEquals(expected, resolveYuyuLink(uri, listOf(other, host), hostFilter = host.id))
        assertTrue(other.listings.isEmpty())
        assertEquals(listOf("@alex/report", "@alex/report"), host.listings)
    }

    @Test
    fun `marketplace failures keep the current screen and distinguish a failed read`() = runTest {
        val host = FakeHost("laptop", "Laptop")
        val prefix = "yuyu://marketplace/@alex/"
        val invalid = resolveYuyuLink(prefix + "report?code=x", listOf(host))
        assertTrue(invalid is YuyuLinkResolution.Notice)
        assertTrue(host.listings.isEmpty())
        val missing = resolveYuyuLink(prefix + "missing", listOf(host))
        assertEquals(YuyuLinkResolution.Notice("Marketplace listing not found."), missing)
        host.goOffline()
        val offline = resolveYuyuLink(prefix + "report", listOf(host))
        assertTrue(offline is YuyuLinkResolution.Notice && offline.canRetry)
        val failed = resolveYuyuLink(prefix + "report", listOf(FakeHost("other", "Other", answers = false)))
        assertTrue(failed is YuyuLinkResolution.Notice && failed.canRetry)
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
    fun `an artifact's address in a reply reads as its title and opens its place, in either scheme`() = runTest {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val host = FakeHost("source", "Laptop", artifacts = setOf(id))
        for (scheme in listOf("kettu", "yuyu")) {
            val address = "$scheme://artifact/$id/frame/rewards"
            for (form in listOf(address, "<$address>", "[$address]($address)", "[kettu://artifact/$id]($address)")) {
                for (nodes in listOf(parseInlineMarkdown("见 $form。"), parsePlainTextLinks("见 $form。"))) {
                    assertEquals(listOf("见 ", "。"), nodes.filterIsInstance<InlineMdNode.Text>().map { it.text })
                    val link = nodes.filterIsInstance<InlineMdNode.Link>().single()
                    assertEquals("Points", linkText(link, mapOf(id to "Points")))
                    assertTrue(linkText(link, emptyMap()) in listOf("Artifact", "产物"))
                    val tap = routeLinkTap(link.url, projectPath = null) as LinkTapDecision.OpenYuyuUri
                    assertEquals(
                        YuyuLinkResolution.OpenRoute(AppRoute.Artifact("source", id, initialPlace = "frame/rewards")),
                        resolveYuyuLink(tap.uri, listOf(host), preferredHostId = host.id),
                    )
                }
            }
        }
    }

    @Test
    fun `an artifact link keeps the name it was given, and code keeps the address`() {
        val id = "art_01M8YG41KWYR99RSENN8EMKZHW"
        for (scheme in listOf("kettu", "yuyu")) {
            val address = "$scheme://artifact/$id"
            val named = mapOf("[Plan]($address)" to "Plan", "[Plan \\[v2\\]]($address)" to "Plan [v2]")
            for ((markdown, name) in named) {
                for (nodes in listOf(parseInlineMarkdown(markdown), parsePlainTextLinks(markdown))) {
                    assertEquals(name, linkText(nodes.single() as InlineMdNode.Link, mapOf(id to "Title")))
                }
            }
            assertEquals(listOf(InlineMdNode.Code(address)), parseInlineMarkdown("`$address`"))
            assertEquals(listOf(InlineMdNode.Text("`open $address`")), parsePlainTextLinks("`open $address`"))
            assertEquals(listOf(MdBlock.CodeBlock("", address)), parseMarkdownBlocks("```\n$address\n```"))
        }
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
    fun `handles invalid kettu paths and session or artifact links containing callback explicitly`() = runTest {
        val artId = "art_01M8YG41KWYR99RSENN8EMKZHW"
        val hostA = FakeHost("h-a", "Mac", artifacts = setOf(artId), sessionIds = setOf("sess_1", "callback-debug-1"))
        val hostB = FakeHost("h-b", "Linux", sessionIds = setOf("sess_2"))

        assertEquals(
            YuyuLinkResolution.Notice("Unsupported Kettu link."),
            resolveYuyuLink("kettu://callback?code=123", hosts = listOf(hostA)),
        )
        assertEquals(
            YuyuLinkResolution.OpenRoute(
                route = AppRoute.Artifact(
                    hostId = "h-a",
                    artifactId = artId,
                    initialPlace = "section/oauth-callback-handling",
                ),
            ),
            resolveYuyuLink(
                "kettu://artifact/$artId/section/oauth-callback-handling",
                hosts = listOf(hostA),
                preferredHostId = "h-a",
            ),
        )
        assertEquals(
            YuyuLinkResolution.OpenRoute(
                route = AppRoute.Session(SessionRef("h-a", "callback-debug-1")),
            ),
            resolveYuyuLink("kettu://session/callback-debug-1", hosts = listOf(hostA), preferredHostId = "h-a"),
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

    @Test
    fun `an artifact link waits for a computer that is still connecting`() = runTest {
        val studio = connecting("studio", "Studio", art)
        launch {
            delay(4_000L)
            studio.connect()
        }

        assertEquals(artifact("studio"), open(artLink, studio))
    }

    @Test
    fun `an artifact link asks the computers that connect later as well`() = runTest {
        val laptop = FakeHost("laptop", "Laptop")
        val studio = connecting("studio", "Studio", art)
        launch {
            delay(4_000L)
            studio.connect()
        }

        assertEquals(artifact("studio"), open(artLink, laptop, studio))
        assertEquals(1, laptop.asked)
    }

    @Test
    fun `an artifact link on a page of a computer waits for that computer alone`() = runTest {
        val laptop = FakeHost("laptop", "Laptop", artifacts = setOf(art))
        val studio = connecting("studio", "Studio", art)
        launch {
            delay(4_000L)
            studio.connect()
        }

        assertEquals(artifact("studio"), open(artLink, laptop, studio, on = "studio"))
        assertEquals(0, laptop.asked)
    }

    @Test
    fun `an artifact on a connected computer opens without a wait for the others`() = runTest {
        val laptop = FakeHost("laptop", "Laptop", artifacts = setOf(art))
        val studio = connecting("studio", "Studio")
        val hosts = { listOf(studio, laptop) }
        var notices = 0

        assertEquals(artifact("laptop"), resolveYuyuLink(artLink, hosts) { notices += 1 })
        assertEquals(0L, currentTime)
        assertEquals(0, notices)

        resolveYuyuLink("kettu://artifact/art_gone", hosts) { notices += 1 }
        assertEquals(1, notices)
    }

    @Test
    fun `a computer that is still connecting is neither offline nor without the artifact`() = runTest {
        val laptop = FakeHost("laptop", "Laptop")
        val studio = connecting("studio", "Studio")
        val notYet = "Can't open this artifact yet. %@ hasn't answered."

        assertEquals(notYet to "Studio", words(open(artLink, studio)))
        assertEquals(notYet to "Studio", words(open(artLink, laptop, studio)))
        assertEquals(notYet to "Studio", words(open(artLink, laptop, studio, on = "studio")))

        val none = open(artLink, connecting("mini", "Mini"), studio)
        assertEquals("Can't open this artifact yet. Some computers haven't answered." to null, words(none))
        assertTrue((none as YuyuLinkResolution.Notice).canRetry)
    }

    @Test
    fun `a computer that does not answer is not said to be without the artifact`() = runTest {
        val studio = FakeHost("studio", "Studio", artifacts = setOf(art), answers = false)

        assertEquals("Can't open this artifact yet. %@ hasn't answered." to "Studio", words(open(artLink, studio)))
        assertEquals(1, studio.asked)
    }

    @Test
    fun `a computer that drops while it is asked is asked again once it is back`() = runTest {
        val studio = FakeHost("studio", "Studio", artifacts = setOf(art), answersAfterMs = 1_000L)
        launch {
            delay(500L)
            studio.drop()
            delay(3_500L)
            studio.connect()
        }

        assertEquals(artifact("studio"), open(artLink, studio))
        assertEquals(2, studio.asked)
    }

    @Test
    fun `a computer that connects while another is asked is asked as well`() = runTest {
        val laptop = FakeHost("laptop", "Laptop", answersAfterMs = 1_000L)
        val studio = connecting("studio", "Studio", art)
        launch {
            delay(500L)
            studio.connect()
        }

        assertEquals(artifact("studio"), open(artLink, laptop, studio))
        assertEquals(1, laptop.asked)
    }

    @Test
    fun `an artifact link waits only for as long as a computer may still connect`() = runTest {
        val offline = "All computers are offline. Connect a computer to open this artifact." to null
        val studio = connecting("studio", "Studio")
        launch {
            delay(4_000L)
            studio.goOffline()
        }
        assertEquals(offline, words(open(artLink, studio)))
        assertEquals(4_000L, currentTime)

        // An app that has only just come back has not started to connect yet.
        assertEquals(offline, words(open(artLink, studio)))
        assertEquals(6_500L, currentTime)

        // On a page of the computer the user can see that it is offline.
        assertEquals(
            "%@ is offline. Connect to open this artifact." to "Studio",
            words(open(artLink, studio, on = "studio")),
        )
        assertEquals(6_500L, currentTime)
    }

    @Test
    fun `a computer that could not be reached is not said to be offline`() = runTest {
        val laptop = FakeHost("laptop", "Laptop")
        val studio = connecting("studio", "Studio")
        val notYet = "Can't open this artifact yet. %@ hasn't answered." to "Studio"
        launch {
            delay(4_000L)
            studio.giveUp()
        }
        assertEquals(notYet, words(open(artLink, studio)))
        assertEquals(4_000L, currentTime)

        // A link that comes after that says the same.
        assertEquals(notYet, words(open(artLink, studio)))
        assertEquals(notYet, words(open(artLink, laptop, studio)))
        assertEquals(notYet, words(open(artLink, laptop, studio, on = "studio")))
        assertEquals(
            "Can't open this session yet. %@ hasn't sent its list." to "Studio",
            words(open("kettu://session/sess_new", laptop, studio)),
        )
        assertEquals("Can't import this provider yet. %@ hasn't answered." to "Studio", words(open(providerLink, studio)))
    }

    @Test
    fun `a provider link waits for a computer that is still connecting`() = runTest {
        val studio = connecting("studio", "Studio")
        val none = open(providerLink, studio)
        assertEquals("Can't import this provider yet. %@ hasn't answered." to "Studio", words(none))
        assertTrue((none as YuyuLinkResolution.Notice).canRetry)

        launch {
            delay(4_000L)
            studio.connect()
        }
        assertEquals("studio", (open(providerLink, studio) as YuyuLinkResolution.OpenProviderImport).hostId)
    }

    @Test
    fun `a link that leads nowhere says so at once`() = runTest {
        val studio = connecting("studio", "Studio")
        assertEquals("Unsupported Kettu link." to null, words(open("kettu://unknown/path", studio)))
        assertEquals("Invalid artifact link." to null, words(open("kettu://artifact/", studio)))
        assertEquals(0L, currentTime)
    }
}
