package com.anzhiyu.yuyucode.android.ui.home

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.NoProject
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.ProjectRepository
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.MemoryTransport
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.NoiseHandshake
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.NoisePattern
import com.anzhiyu.yuyucode.kit.remote.PROTOCOL_VERSION
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelaySocket
import com.anzhiyu.yuyucode.kit.remote.RelaySocketClosedException
import com.anzhiyu.yuyucode.kit.remote.RelaySocketMessage
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.pongMessage
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

@OptIn(ExperimentalCoroutinesApi::class)
class HomeProjectsCompletenessTest {

    private class ScriptedHostChannel : HostChannel {
        private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 64)
        override val events: Flow<HostEvent> = _events

        val callCounts = ConcurrentHashMap<String, AtomicInteger>()
        private val handlers = ConcurrentHashMap<String, suspend (Int, JsonObject) -> JsonElement?>()

        fun handle(method: String, handler: suspend (callIndex: Int, params: JsonObject) -> JsonElement?): ScriptedHostChannel {
            handlers[method] = handler
            return this
        }

        fun count(method: String): Int = callCounts[method]?.get() ?: 0

        suspend fun emitEvent(name: String, payload: JsonObject) {
            _events.emit(HostEvent(name = name, payload = payload))
        }

        override suspend fun request(method: String, params: JsonObject): JsonElement? {
            val index = callCounts.computeIfAbsent(method) { AtomicInteger(0) }.incrementAndGet()
            handlers[method]?.let { return it(index, params) }
            return when (method) {
                "sessions.list" -> YuyuJson.encodeToJsonElement(emptyList<SessionSummary>())
                "projects.list" -> YuyuJson.encodeToJsonElement(emptyList<Project>())
                "projects.noProject" -> YuyuJson.encodeToJsonElement(NoProject())
                "agents.list" -> YuyuJson.encodeToJsonElement(emptyList<AgentStatus>())
                "agents.options" -> YuyuJson.encodeToJsonElement(emptyList<AgentOptions>())
                "tasks.list" -> YuyuJson.encodeToJsonElement(emptyList<TaskSummary>())
                "bots.list" -> YuyuJson.encodeToJsonElement(BotList.EMPTY)
                "providers.list" -> YuyuJson.encodeToJsonElement(emptyList<HostModelProvider>())
                "agentProviders.listAll" -> buildJsonObject {}
                "sessions.show", "sessions.watch", "sessions.unwatch" -> buildJsonObject {}
                "workflows.suggestions" -> buildJsonArray {}
                else -> JsonNull
            }
        }
    }

    private fun host(
        name: String,
        keyByte: Byte,
        channel: HostChannel = ScriptedHostChannel(),
        dispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Unconfined,
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = name,
            publicKey = ByteArray(32) { keyByte },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = dispatcher,
    )

    private fun hostState(
        host: HostModel,
        projects: List<Project> = emptyList(),
        sessions: List<SessionSummary> = emptyList(),
        noProject: NoProject? = null,
    ): HostUiState = HostUiState(
        id = host.id,
        name = host.knownHost.name,
        linkVisual = HostLinkVisual.Online,
        projects = projects,
        sessions = sessions,
        noProject = noProject,
        loaded = true,
    )

    private fun session(
        id: String,
        projectPath: String,
        archivedAt: Double? = null,
        worktree: SessionWorktree? = null,
        pinnedAt: Double? = null,
        pinScope: PinScope? = null,
        updatedAt: Double = 2_000.0,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = projectPath,
        title = "Session $id",
        status = SessionStatus.READY,
        origin = SessionOrigin.USER,
        archivedAt = archivedAt,
        worktree = worktree,
        pinnedAt = pinnedAt,
        pinScope = pinScope,
        createdAt = 1_000.0,
        updatedAt = updatedAt,
    )

    @Test
    fun `projects with no sessions ever opened are shown by default and counted when empty hidden`() {
        val h = host("Desk", 1)
        try {
            val active = Project(path = "/work/active", name = "active", lastOpenedAt = 2_000.0)
            val neverOpened = Project(path = "/work/fresh", name = "fresh", lastOpenedAt = 1_000.0)
            val st = hostState(
                h,
                projects = listOf(active, neverOpened),
                sessions = listOf(session("s1", "/work/active")),
            )

            val shown = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to st),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(listOf("/work/active", "/work/fresh"), shown.flatItems.mapNotNull { it.project?.path })
            assertEquals(2, shown.visibleProjectCount)
            assertEquals(0, shown.hiddenEmptyCount)

            val hidden = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to st),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = false,
                flatOrder = emptyList(),
            )
            assertEquals(listOf("/work/active"), hidden.flatItems.mapNotNull { it.project?.path })
            assertEquals(1, hidden.hiddenEmptyCount)
        } finally {
            h.stop()
        }
    }

    @Test
    fun `projects with only archived sessions stay visible by default and keep archived count`() {
        val h = host("Desk", 2)
        try {
            val archivedOnly = Project(path = "/work/legacy", name = "legacy", lastOpenedAt = 2_000.0)
            val st = hostState(
                h,
                projects = listOf(archivedOnly),
                sessions = listOf(session("s-arch", "/work/legacy", archivedAt = 3_000.0)),
            )

            val snapshot = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to st),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            val row = snapshot.flatItems.single()
            assertEquals("/work/legacy", row.project?.path)
            assertEquals(1, row.archivedCount)
            assertTrue(row.nodes.isEmpty())
        } finally {
            h.stop()
        }
    }

    @Test
    fun `same project name and identical path across multiple computers stay distinct in grouped and flat layouts`() {
        val mac = host("MacBook", 3)
        val linux = host("Workstation", 4)
        try {
            val sharedPath = "/workspace/kettu"
            val macState = hostState(
                mac,
                projects = listOf(Project(path = sharedPath, name = "kettu", lastOpenedAt = 3_000.0)),
                sessions = listOf(session("s-mac", sharedPath, updatedAt = 3_000.0)),
            )
            val linuxState = hostState(
                linux,
                projects = listOf(Project(path = sharedPath, name = "kettu", lastOpenedAt = 2_000.0)),
                sessions = listOf(session("s-linux", sharedPath, updatedAt = 2_000.0)),
            )

            for (layout in HomeProjectLayout.entries) {
                for (sort in HomeProjectSort.entries) {
                    val snapshot = HomeProjectsSnapshot.build(
                        hostPairs = listOf(mac to macState, linux to linuxState),
                        several = true,
                        layout = layout,
                        sort = sort,
                        showEmpty = true,
                        flatOrder = emptyList(),
                    )
                    assertEquals(2, snapshot.visibleProjectCount, "layout=$layout sort=$sort")
                    val displayedHostIds = snapshot.allDisplayedItems.map { it.host.id }.toSet()
                    assertEquals(setOf(mac.id, linux.id), displayedHostIds, "layout=$layout sort=$sort")
                }
            }
        } finally {
            mac.stop()
            linux.stop()
        }
    }

    @Test
    fun `project with only worktree sessions stays visible and non-empty`() {
        val h = host("Desk", 5)
        try {
            val repo = Project(path = "/work/app", name = "app", lastOpenedAt = 2_000.0)
            val wtSession = session(
                id = "s-wt",
                projectPath = "/work/app",
                worktree = SessionWorktree(
                    path = "/work/app/.worktrees/feat-x",
                    branch = "feat-x",
                    base = "dev",
                    baseOid = "0123456789abcdef0123456789abcdef01234567",
                    state = "ready",
                ),
            )
            val st = hostState(h, projects = listOf(repo), sessions = listOf(wtSession))

            val snapshot = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to st),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = false,
                flatOrder = emptyList(),
            )
            val row = snapshot.flatItems.single()
            assertEquals("/work/app", row.project?.path)
            assertEquals(listOf("s-wt"), row.nodes.map { it.parentId })
            assertFalse(row.isEmptyProject)
        } finally {
            h.stop()
        }
    }

    @Test
    fun `sessions in secondary folders, nested repos, or non-canonical Windows paths attach to their project`() {
        val h = host("WinBox", 6)
        try {
            val multiFolder = Project(
                path = """C:\Users\Dev\MainApp""",
                name = "MainApp",
                folders = listOf("""C:\Users\Dev\MainApp""", """C:\Users\Dev\SharedLib"""),
                repositories = listOf(
                    ProjectRepository(path = """C:\Users\Dev\MainApp""", name = "MainApp", source = "root", git = true),
                    ProjectRepository(
                        path = """C:\Users\Dev\MainApp\packages\nested""",
                        name = "nested",
                        source = "discovered",
                        git = true,
                    ),
                ),
                lastOpenedAt = 2_000.0,
            )
            val secondaryJson = buildJsonObject {
                put("id", "s-secondary")
                put("agentId", "codex")
                put("projectPath", """C:\Users\Dev\SharedLib""")
                put("projectOwner", """C:\Users\Dev\MainApp""")
                put("status", "ready")
                put("createdAt", 1_000.0)
                put("updatedAt", 3_000.0)
            }
            val nestedWorktreeJson = buildJsonObject {
                put("id", "s-nested-wt")
                put("agentId", "codex")
                put("projectPath", """c:/users/dev/mainapp/packages/nested/""")
                put("status", "ready")
                put("worktree", buildJsonObject {
                    put("path", """C:\Users\Dev\MainApp\.worktrees\wt-1""")
                    put("branch", "feat/nested")
                    put("base", "main")
                    put("baseOid", "0123456789abcdef0123456789abcdef01234567")
                    put("state", "ready")
                })
                put("createdAt", 1_100.0)
                put("updatedAt", 4_000.0)
            }
            val secondarySession = YuyuJson.decodeFromJsonElement<SessionSummary>(secondaryJson)
            val nestedSession = YuyuJson.decodeFromJsonElement<SessionSummary>(nestedWorktreeJson)
            val st = hostState(
                h,
                projects = listOf(multiFolder),
                sessions = listOf(secondarySession, nestedSession),
            )

            // Even with Show empty projects OFF, the project must stay visible with both sessions attached.
            val snapshot = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to st),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = false,
                flatOrder = emptyList(),
            )
            assertEquals(1, snapshot.flatItems.size)
            val row = snapshot.flatItems.single()
            assertEquals("""C:\Users\Dev\MainApp""", row.project?.path)
            assertEquals(setOf("s-secondary", "s-nested-wt"), row.nodes.map { it.parentId }.toSet())
            assertFalse(row.isEmptyProject)
        } finally {
            h.stop()
        }
    }

    @Test
    fun `sessions arriving before projects list or outside active projects still appear on Home matching All sessions`() {
        val h = host("Desk", 7)
        try {
            // Case 1: sessions arrived before projects.list returned (state.projects is still empty).
            val beforeProjectsState = hostState(
                h,
                projects = emptyList(),
                sessions = listOf(
                    session("s-alpha", "/work/alpha", updatedAt = 3_000.0),
                    session("s-beta", "/work/beta", updatedAt = 2_000.0),
                ),
            )
            val beforeSnapshot = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to beforeProjectsState),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(
                setOf("/work/alpha", "/work/beta"),
                beforeSnapshot.flatItems.mapNotNull { it.project?.path }.toSet(),
            )
            assertEquals(2, beforeSnapshot.visibleProjectCount)

            // Case 2: projects.list arrived with alpha + empty gamma, while beta has a live session
            // (e.g. unregistered folder or archived project with an active session visible in All sessions).
            val archivedBeta = Project(path = "/work/beta", name = "Beta Custom", archivedAt = 1_500.0)
            val afterProjectsState = hostState(
                h,
                projects = listOf(
                    Project(path = "/work/alpha", name = "Alpha", lastOpenedAt = 3_000.0),
                    Project(path = "/work/gamma", name = "Gamma", lastOpenedAt = 1_000.0),
                    archivedBeta,
                ),
                sessions = listOf(
                    session("s-alpha", "/work/alpha", updatedAt = 3_000.0),
                    session("s-beta", "/work/beta", updatedAt = 2_000.0),
                ),
            )
            val afterSnapshot = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to afterProjectsState),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(
                setOf("/work/alpha", "/work/beta", "/work/gamma"),
                afterSnapshot.flatItems.mapNotNull { it.project?.path }.toSet(),
            )
            assertEquals(
                "Beta Custom",
                afterSnapshot.flatItems.first { it.project?.path == "/work/beta" }.displayName,
            )
        } finally {
            h.stop()
        }
    }

    @Test
    fun `project whose only live session is pinned to Pinned is not hidden when hiding empty projects`() {
        val h = host("Desk", 8)
        try {
            val proj = Project(path = "/work/pinned-sess", name = "pinned-sess", lastOpenedAt = 2_000.0)
            val pinnedSession = session(
                id = "s-pin",
                projectPath = "/work/pinned-sess",
                pinnedAt = 3_000.0,
                pinScope = PinScope.SIDEBAR,
            )
            val st = hostState(
                h,
                projects = listOf(proj),
                sessions = listOf(pinnedSession),
                noProject = NoProject(sidebarPins = true),
            )

            val snapshot = HomeProjectsSnapshot.build(
                hostPairs = listOf(h to st),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = false,
                flatOrder = emptyList(),
            )
            assertEquals(listOf("s-pin"), snapshot.pinned.nodes.map { it.parentId })
            assertEquals(listOf("/work/pinned-sess"), snapshot.flatItems.mapNotNull { it.project?.path })
            assertEquals(0, snapshot.hiddenEmptyCount)
        } finally {
            h.stop()
        }
    }

    @Test
    fun `projects and sessions arriving in either order and transient projects list failure converge to full project list`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val projectsGate = CompletableDeferred<List<Project>>()
        val sessionsGate = CompletableDeferred<List<SessionSummary>>()

        // 1) projects.list arrives BEFORE sessions.list on cold connect.
        val channelProjectsFirst = ScriptedHostChannel()
            .handle("projects.list") { _, _ -> YuyuJson.encodeToJsonElement(projectsGate.await()) }
            .handle("sessions.list") { _, _ -> YuyuJson.encodeToJsonElement(sessionsGate.await()) }

        val hostProjectsFirst = host("HostA", 9, channel = channelProjectsFirst, dispatcher = dispatcher)
        try {
            runCurrent()
            projectsGate.complete(
                listOf(
                    Project(path = "/work/a", name = "A"),
                    Project(path = "/work/empty", name = "Empty"),
                ),
            )
            runCurrent()
            sessionsGate.complete(listOf(session("s-a", "/work/a")))
            runCurrent()

            val snap = HomeProjectsSnapshot.build(
                hostPairs = listOf(hostProjectsFirst to hostProjectsFirst.state.value),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(listOf("/work/a", "/work/empty"), snap.flatItems.mapNotNull { it.project?.path })
            assertEquals(listOf("s-a"), snap.flatItems.first { it.project?.path == "/work/a" }.nodes.map { it.parentId })
        } finally {
            hostProjectsFirst.stop()
        }

        // 2) sessions.list succeeds while projects.list fails transiently on round 1 -> must retry and recover empty projects too.
        val channelProjectsFailsOnce = ScriptedHostChannel()
            .handle("sessions.list") { _, _ ->
                YuyuJson.encodeToJsonElement(listOf(session("s-live", "/work/live")))
            }
            .handle("projects.list") { call, _ ->
                if (call == 1) throw RuntimeException("transient projects.list timeout")
                YuyuJson.encodeToJsonElement(
                    listOf(
                        Project(path = "/work/live", name = "Live"),
                        Project(path = "/work/empty-only", name = "EmptyOnly"),
                    ),
                )
            }

        val hostRetry = host("HostB", 10, channel = channelProjectsFailsOnce, dispatcher = dispatcher)
        try {
            runCurrent()
            advanceTimeBy(1_000L)
            runCurrent()

            assertTrue(channelProjectsFailsOnce.count("projects.list") >= 2)
            assertTrue(hostRetry.hasLiveListsSnapshot)
            assertEquals(
                listOf("/work/live", "/work/empty-only"),
                hostRetry.state.value.projects.map { it.path },
            )
        } finally {
            hostRetry.stop()
        }
    }

    @Test
    fun `simultaneous LAN and relay routes preserve all projects across route move`() = runBlocking<Unit> {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("127.0.0.1", 42420)
        val relayOrigin = "https://relay.example.test"
        val relayId = Relay.hostId(hostKey.publicKey)
        val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        val expectedProjects = listOf(
            Project(path = "/work/p1", name = "p1", lastOpenedAt = 3_000.0),
            Project(path = "/work/p2", name = "p2", lastOpenedAt = 2_000.0),
            Project(path = "/work/p3-empty", name = "p3-empty", lastOpenedAt = 1_000.0),
        )
        val expectedSessions = listOf(
            session("s1", "/work/p1", updatedAt = 3_000.0),
            session("s2", "/work/p2", updatedAt = 2_000.0),
        )

        val directGate = CompletableDeferred<Unit>()
        fun serveHostTransport(transport: MemoryTransport, direct: Boolean) {
            serverScope.launch {
                try {
                    val hs = NoiseHandshake(
                        pattern = NoisePattern.IK,
                        role = NoiseHandshake.Role.Responder { true },
                        staticKey = hostKey,
                    )
                    hs.readMessage(transport.receive())
                    if (!direct) delay(250L)
                    transport.send(hs.writeMessage())
                    val ch = NoiseChannel(hs.split())
                    fun sendJson(obj: JsonObject) {
                        for (frame in ch.seal(NoiseChannel.Message.Json(obj))) transport.send(frame)
                    }
                    val hello = ch.open(transport.receive()) as NoiseChannel.Message.Json
                    val isResume = hello.value.obj("resume") != null
                    val welcome = LinkedHashMap<String, JsonElement>()
                    welcome["type"] = JsonPrimitive("welcome")
                    welcome["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
                    welcome["host"] = jsonObj("name" to "DualHost", "platform" to "macos", "version" to "0.1.90")
                    welcome["features"] = JsonArray(emptyList())
                    welcome["terminal"] = JsonPrimitive(false)
                    welcome["addresses"] = JsonArray(listOf(jsonObj("host" to directAddr.host, "port" to directAddr.port)))
                    welcome["resume"] = JsonPrimitive("tok_dual")
                    if (isResume) welcome["resumed"] = jsonObj("request" to 0)
                    sendJson(JsonObject(welcome))

                    while (true) {
                        val msg = ch.open(transport.receive()) as? NoiseChannel.Message.Json ?: continue
                        when (msg.value.str("type")) {
                            "ping" -> {
                                // Keep the relay slower than LAN for live RTT samples as well as the handshake.
                                if (!direct) delay(250L)
                                sendJson(pongMessage())
                            }
                            "request" -> {
                                val wireId = msg.value.int("id")!!
                                val result: JsonElement = when (msg.value.str("method")) {
                                    "sessions.list" -> YuyuJson.encodeToJsonElement(expectedSessions)
                                    "projects.list" -> YuyuJson.encodeToJsonElement(expectedProjects)
                                    "projects.noProject" -> YuyuJson.encodeToJsonElement(NoProject())
                                    "agents.list" -> YuyuJson.encodeToJsonElement(emptyList<AgentStatus>())
                                    "agents.options" -> YuyuJson.encodeToJsonElement(emptyList<AgentOptions>())
                                    "tasks.list" -> YuyuJson.encodeToJsonElement(emptyList<TaskSummary>())
                                    "bots.list" -> YuyuJson.encodeToJsonElement(BotList.EMPTY)
                                    "providers.list" -> YuyuJson.encodeToJsonElement(emptyList<HostModelProvider>())
                                    "agentProviders.listAll" -> buildJsonObject {}
                                    else -> JsonNull
                                }
                                sendJson(jsonObj("type" to "response", "id" to wireId, "result" to result))
                            }
                        }
                    }
                } catch (_: Throwable) {
                }
            }
        }

        val known = KnownHost(
            name = "DualHost",
            publicKey = hostKey.publicKey,
            addresses = listOf(directAddr),
            relay = HostRelay(id = relayId, urls = listOf(relayOrigin)),
        )
        val remote = RemoteChannel(
            host = known,
            client = ClientInfo(version = "0.0.42"),
            deviceKey = { deviceKey },
            relay = RemoteChannel.RelayAccess(
                main = relayOrigin,
                token = { "tok" },
                open = { _, _ ->
                    val (cMem, sMem) = MemoryTransport.pair()
                    serveHostTransport(sMem, direct = false)
                    object : RelaySocket {
                        private var joinedSent = false
                        override suspend fun open() = Unit
                        override fun send(message: RelaySocketMessage) {
                            when (message) {
                                is RelaySocketMessage.Text -> Unit
                                is RelaySocketMessage.Data -> cMem.send(message.data)
                            }
                        }
                        override suspend fun receive(): RelaySocketMessage {
                            if (!joinedSent) {
                                joinedSent = true
                                return RelaySocketMessage.Text("""{"type":"joined"}""")
                            }
                            return try {
                                RelaySocketMessage.Data(cMem.receive())
                            } catch (_: Throwable) {
                                throw RelaySocketClosedException(1000)
                            }
                        }
                        override suspend fun drained(below: Int) = cMem.drained(below)
                        override fun close() = cMem.close()
                    }
                },
            ),
            timing = RemoteChannel.Timing(attemptMs = 3_000L, compareAfterMs = 60_000L),
            connect = {
                // Hold the initial direct dial until unlocked so Relay connects first without
                // placing the LAN address on failure cooldown, then route move switches to Direct.
                directGate.await()
                val (cMem, sMem) = MemoryTransport.pair()
                serveHostTransport(sMem, direct = true)
                cMem
            },
        )
        val hostModel = HostModel(known, remote, deviceCache = null, dispatcher = Dispatchers.Unconfined)
        try {
            remote.start()
            withTimeout(10_000L) {
                hostModel.state.first {
                    it.linkVisual == HostLinkVisual.Online &&
                        it.projects.size == 3 &&
                        hostModel.hasLiveListsSnapshot
                }
            }
            delay(50L)
            assertTrue(remote.reachState.value is HostReach.Relay)

            // Unlock LAN and trigger path comparison to switch from Relay to LAN while online.
            directGate.complete(Unit)
            remote.comparePaths()
            withTimeout(10_000L) {
                remote.reachState.first { it is HostReach.Direct }
            }
            delay(100L)

            val snap = HomeProjectsSnapshot.build(
                hostPairs = listOf(hostModel to hostModel.state.value),
                several = false,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(listOf("/work/p1", "/work/p2", "/work/p3-empty"), snap.flatItems.mapNotNull { it.project?.path })
            assertEquals(3, snap.visibleProjectCount)
        } finally {
            hostModel.stop()
            serverScope.cancel()
        }
    }

    @Test
    fun `more projects than a single screen are all kept without truncation`() {
        val h1 = host("MacBook", 11)
        val h2 = host("LinuxBox", 12)
        try {
            val p1 = (1..18).map { i -> Project(path = "/mac/proj-$i", name = "mac-proj-$i", lastOpenedAt = i * 1_000.0) }
            val p2 = (1..16).map { i -> Project(path = "/linux/proj-$i", name = "linux-proj-$i", lastOpenedAt = i * 1_000.0) }
            val s1 = hostState(h1, projects = p1, sessions = listOf(session("s-m1", "/mac/proj-1")))
            val s2 = hostState(h2, projects = p2, sessions = listOf(session("s-l1", "/linux/proj-1")))

            val grouped = HomeProjectsSnapshot.build(
                hostPairs = listOf(h1 to s1, h2 to s2),
                several = true,
                layout = HomeProjectLayout.COMPUTER,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(34, grouped.visibleProjectCount)
            assertEquals(34, grouped.allDisplayedItems.size)
            assertEquals(18, grouped.groups[0].items.size)
            assertEquals(16, grouped.groups[1].items.size)

            val flat = HomeProjectsSnapshot.build(
                hostPairs = listOf(h1 to s1, h2 to s2),
                several = true,
                layout = HomeProjectLayout.FLAT,
                sort = HomeProjectSort.CUSTOM,
                showEmpty = true,
                flatOrder = emptyList(),
            )
            assertEquals(34, flat.visibleProjectCount)
            assertEquals(34, flat.flatItems.size)
        } finally {
            h1.stop()
            h2.stop()
        }
    }
}
