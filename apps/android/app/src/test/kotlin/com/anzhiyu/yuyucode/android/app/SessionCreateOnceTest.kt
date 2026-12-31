package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.board.createSubSessionOnce
import com.anzhiyu.yuyucode.android.ui.newsession.ComposeKind
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionAttachmentStorage
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionAttachmentsController
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionFormState
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionGitTarget
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionPendingAttachment
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionPreparedSessionController
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionUploadedAttachments
import com.anzhiyu.yuyucode.android.ui.newsession.WorktreeChoice
import com.anzhiyu.yuyucode.android.ui.newsession.createNewSessionOnce
import com.anzhiyu.yuyucode.android.ui.newsession.newSessionWorktree
import com.anzhiyu.yuyucode.android.ui.newsession.submitNewSession
import com.anzhiyu.yuyucode.android.ui.newsession.syncNewSessionGitMetadata
import com.anzhiyu.yuyucode.android.ui.session.delegateViaCreateSession
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BranchInfo
import com.anzhiyu.yuyucode.kit.model.BranchList
import com.anzhiyu.yuyucode.kit.model.BranchName
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.GitStatus
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.NewSessionWorkspace
import com.anzhiyu.yuyucode.kit.model.NewWorktree
import com.anzhiyu.yuyucode.kit.model.PluginMentionRef
import com.anzhiyu.yuyucode.kit.model.ProjectWorktreeSettings
import com.anzhiyu.yuyucode.kit.model.ProviderProtocol
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** Verifies `sessions.create` sends once across reconnects in New Session, Sub-Session, and Delegate. */
class SessionCreateOnceTest {
    private lateinit var locale: String

    @BeforeEach
    fun setUp() {
        locale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = locale
    }

    private val dropped = HostRpcException("host_restarted", "Dropped")
    private val refused = HostRpcException("invalid_params", "Bad request")
    private val offline = HostRpcException("offline", "Offline")

    private val providerA = SessionProviderView(
        providerId = "prov-a",
        model = "claude-sonnet-4",
        protocol = ProviderProtocol.ANTHROPIC,
    )
    private val providerB = SessionProviderView(
        providerId = "prov-b",
        model = "claude-opus-4",
        protocol = ProviderProtocol.ANTHROPIC,
    )

    private class MemoryAttachmentStorage : NewSessionAttachmentStorage {
        private val files = LinkedHashMap<String, ByteArray>()

        override fun readShared(file: SharedFile): Pair<ByteArray, String> =
            file.name.toByteArray() to "text/plain"

        override fun discardShared(file: SharedFile) = Unit

        override fun saveTemp(
            bytes: ByteArray,
            mimeType: String,
            name: String,
        ): NewSessionPendingAttachment.LocalFile {
            val path = "mem/${files.size}/$name"
            files[path] = bytes
            return NewSessionPendingAttachment.LocalFile(path = path, mimeType = mimeType, name = name)
        }

        override fun readTemp(source: NewSessionPendingAttachment.LocalFile): ByteArray =
            files.getValue(source.path)

        override fun discardTemp(source: NewSessionPendingAttachment.LocalFile) {
            files.remove(source.path)
        }

        override fun createThumbnail(bytes: ByteArray, mimeType: String): String? = null

        fun stage(
            id: String,
            name: String,
            mimeType: String = "image/png",
            bytes: ByteArray = byteArrayOf(1, 2, 3),
        ): NewSessionPendingAttachment {
            val saved = saveTemp(bytes, mimeType, name)
            return NewSessionPendingAttachment(
                id = id,
                preview = Attachment(
                    id = id,
                    type = "image",
                    name = name,
                    mimeType = mimeType,
                    size = bytes.size.toLong(),
                ),
                source = saved,
            )
        }
    }

    /** Simulates a host whose `sessions.create` deduplicates by `requestId`. */
    private class CreateHost(name: String, keyByte: Byte) {
        val createIds = mutableListOf<String?>()
        val createParams = mutableListOf<JsonObject>()
        var afterUpload: () -> Unit = {}
        val uploadedNames = mutableListOf<String>()
        val removedAttachments = mutableListOf<String>()
        val delegationCalls = mutableListOf<JsonObject>()
        val nextCreateErrors = ArrayDeque<Throwable>()
        val branchByProject = LinkedHashMap<String, String>()

        private val createdByRequestId = LinkedHashMap<String, SessionSummary>()
        private val recordedDelegations = LinkedHashSet<Pair<String?, String?>>()
        var createdCount: Int = 0
            private set
        private var attachmentSeq: Int = 0

        val channel = FixtureChannel(fallback = ::answer)
        val host = HostModel(
            knownHost = KnownHost(name = name, publicKey = ByteArray(32) { keyByte }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )

        private fun answer(method: String, params: JsonObject): JsonElement? = when (method) {
            "sessions.create" -> {
                val requestId = params.str("requestId")
                createIds += requestId
                createParams += params
                val queued = nextCreateErrors.removeFirstOrNull()
                if (queued != null) {
                    if (queued is HostRpcException && queued.code == "host_restarted" && requestId != null) {
                        // Simulate the host having actually created the session before the answer was lost.
                        createdByRequestId.getOrPut(requestId) { makeSummary(params) }
                    }
                    throw queued
                }
                val summary = if (requestId != null) {
                    createdByRequestId.getOrPut(requestId) { makeSummary(params) }
                } else {
                    makeSummary(params)
                }
                YuyuJson.encodeToJsonElement(summary)
            }
            "attachments.add" -> {
                attachmentSeq += 1
                val source = params["source"]?.jsonObject
                val name = source?.str("name") ?: "file-$attachmentSeq"
                val mimeType = source?.str("mimeType") ?: "image/png"
                uploadedNames += name
                afterUpload()
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-$attachmentSeq",
                        type = "image",
                        name = name,
                        mimeType = mimeType,
                        size = 3,
                    ),
                )
            }
            "attachments.remove" -> {
                params.str("id")?.let { removedAttachments += it }
                JsonNull
            }
            "sessions.recordRemoteDelegation" -> {
                delegationCalls += params
                recordedDelegations += (params.str("delegationId") to params.str("phase"))
                buildJsonObject { put("entryId", "entry-${recordedDelegations.size}") }
            }
            "projects.worktreeSettings" -> YuyuJson.encodeToJsonElement(ProjectWorktreeSettings())
            "git.status" -> {
                val path = params.str("projectPath").orEmpty()
                val branch = branchByProject[path] ?: "main"
                YuyuJson.encodeToJsonElement(
                    GitStatus(
                        projectPath = path,
                        repo = GitStatus.Repository(root = path, gitDir = "$path/.git"),
                        head = GitStatus.Head(branch = branch, oid = "1111111"),
                        defaultBranch = branch,
                    ),
                )
            }
            "git.branches" -> {
                val path = params.str("projectPath").orEmpty()
                val branch = branchByProject[path] ?: "main"
                YuyuJson.encodeToJsonElement(
                    BranchList(branches = listOf(BranchInfo(name = branch, current = true))),
                )
            }
            else -> throw HostRpcException("unknown_method", "Not stubbed: $method")
        }

        private fun makeSummary(params: JsonObject): SessionSummary {
            createdCount += 1
            return SessionSummary(
                id = "session-$createdCount",
                agentId = params.str("agentId") ?: "codex",
                projectPath = params.str("projectPath").orEmpty(),
                title = "Session $createdCount",
                status = SessionStatus.READY,
            )
        }

        fun stop() {
            host.stop()
        }
    }

    @Test
    fun offlineDuringWorktreeLookupKeepsDraft() = checkSubmission("lookup", "This computer is offline.")

    @Test
    fun offlineBetweenUploadsStopsBeforeTheSecondFile() = checkSubmission("upload", "This computer is offline.")

    @Test
    fun reconnectedWorkflowRequiresRetry() =
        checkSubmission("workflow", "The connection to the computer dropped. Try again once it's back.")

    @Test
    fun changedSelectionRequiresAnAgent() = checkSubmission("agent", "Choose an agent first.")

    @Test
    fun unchangedSelectionSendsOnce() = checkSubmission("send", null)

    private fun checkSubmission(step: String, expected: String?) = runTest {
        val computer = CreateHost("Studio", 1)
        val host = computer.host
        fun disconnect() = host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
        try {
            val agent = AgentStatus(id = "codex", name = "Codex", state = "ready", isDefault = true)
            computer.channel.respond("agents.list", YuyuJson.encodeToJsonElement(listOf(agent)))
            host.refreshAll()
            host.applyHostSettings(HostSettings())
            val form = NewSessionFormState(
                host.id, "/work/app", false, agent.id, null, "my draft", emptyList(), emptyList(), host.id,
            )
            val storage = MemoryAttachmentStorage()
            val items = if (step == "upload") {
                computer.afterUpload = ::disconnect
                listOf(storage.stage("1", "one.png"), storage.stage("2", "two.png"))
            } else emptyList()
            if (step == "lookup") computer.channel.handle("git.status") {
                disconnect()
                JsonNull
            }
            if (step == "workflow") form.composeKind = ComposeKind.Workflow
            var sent = 0
            submitNewSession(
                scope = this, host = host, selectedAgent = agent, isOnline = true, form = form,
                inWorktree = step == "lookup", selectedWorkflow = WorkflowEntry(id = "flow", name = "Flow"),
                customFullBranch = null, branchError = null,
                preparedController = NewSessionPreparedSessionController(this),
                attachmentsController = NewSessionAttachmentsController(this, storage, Dispatchers.Unconfined, initial = items),
                onSent = { sent++ }, onNavigate = {},
            )
            assertTrue(form.submitting)
            if (step == "workflow") {
                disconnect()
                host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            }
            if (step == "agent") form.selectedAgentId = "other"
            testScheduler.advanceUntilIdle()
            assertFalse(form.submitting)
            assertEquals(expected, form.errorText)
            assertEquals("my draft", form.draftFieldValue.text)
            if (step == "upload") assertEquals(listOf("one.png"), computer.uploadedNames)
            assertEquals(if (expected == null) 1 else 0, sent)
            assertEquals(sent, computer.createIds.size)
            assertFalse(computer.channel.recorded.any { it.method == "tasks.start" })
        } finally {
            computer.stop()
        }
    }

    @Test
    fun `new session reuses requestId after disconnect even when defaults and preparedId change`() = runBlocking {
        val computer = CreateHost("Studio", 1)
        try {
            computer.nextCreateErrors.addLast(dropped)
            val firstError = runCatching {
                createNewSessionOnce(
                    host = computer.host,
                    agentId = "claude-code",
                    projectPath = "/work/app",
                    promptText = "Fix the crash",
                    options = mapOf("model" to ConfigValue.Text("sonnet")),
                    pickedOptions = emptyMap(),
                    preparedId = "prep-1",
                    worktree = NewWorktree(base = "main", branch = "feat/fix"),
                    pickedWorktreeBase = null,
                    provider = SessionProviderArg.Provider(providerA),
                    pickedProvider = null,
                )
            }.exceptionOrNull()
            assertNotNull(firstError)
            assertEquals(
                "Studio didn't answer, so the message may have arrived.",
                computer.host.sendFailureWords(firstError!!),
            )

            // Reconnect changes auto-resolved options, default provider, preparedId, and auto-filled base.
            val created = createNewSessionOnce(
                host = computer.host,
                agentId = "claude-code",
                projectPath = "/work/app",
                promptText = "Fix the crash",
                options = mapOf("model" to ConfigValue.Text("opus")),
                pickedOptions = emptyMap(),
                preparedId = "prep-2",
                worktree = NewWorktree(base = "develop", branch = "feat/fix"),
                pickedWorktreeBase = null,
                provider = SessionProviderArg.Provider(providerB),
                pickedProvider = null,
            )

            assertEquals("session-1", created.id)
            assertEquals(1, computer.createdCount)
            assertEquals(2, computer.createIds.size)
            assertFalse(computer.createIds[0].isNullOrBlank())
            assertEquals(computer.createIds[0], computer.createIds[1])
        } finally {
            computer.stop()
        }
    }

    @Test
    fun `new session rotates requestId after refusal or when any user choice changes`() = runBlocking {
        val computer = CreateHost("Studio", 2)
        try {
            // Host refusal rotates requestId on retry.
            computer.nextCreateErrors.addLast(refused)
            val err = runCatching {
                createNewSessionOnce(
                    host = computer.host,
                    agentId = "codex",
                    projectPath = "/work/app",
                    promptText = "Run checks",
                )
            }.exceptionOrNull()
            assertEquals("Bad request", computer.host.sendFailureWords(err!!))
            createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Run checks",
            )
            assertEquals(2, computer.createIds.size)
            assertNotEquals(computer.createIds[0], computer.createIds[1])

            // Changing 1 char of prompt rotates requestId after disconnect.
            computer.nextCreateErrors.addLast(dropped)
            runCatching {
                createNewSessionOnce(
                    host = computer.host,
                    agentId = "codex",
                    projectPath = "/work/app",
                    promptText = "Run test",
                )
            }
            val beforeEdit = computer.createIds.last()
            createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Run tests",
            )
            assertNotEquals(beforeEdit, computer.createIds.last())

            // Changing picked options, picked provider, picked worktree base, role, doc, or mention rotates requestId.
            suspend fun disconnectAndRetryWithChange(
                first: suspend () -> SessionSummary,
                changed: suspend () -> SessionSummary,
            ) {
                computer.nextCreateErrors.addLast(dropped)
                runCatching { first() }
                val firstId = computer.createIds.last()
                changed()
                assertNotEquals(firstId, computer.createIds.last())
            }

            disconnectAndRetryWithChange(
                first = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        pickedOptions = mapOf("model" to ConfigValue.Text("a")),
                    )
                },
                changed = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        pickedOptions = mapOf("model" to ConfigValue.Text("b")),
                    )
                },
            )
            disconnectAndRetryWithChange(
                first = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        pickedProvider = null,
                    )
                },
                changed = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        pickedProvider = SessionProviderArg.Official,
                    )
                },
            )
            disconnectAndRetryWithChange(
                first = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        worktree = NewWorktree(base = "main", branch = "feat/a"),
                        pickedWorktreeBase = "main",
                    )
                },
                changed = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        worktree = NewWorktree(base = "release", branch = "feat/a"),
                        pickedWorktreeBase = "release",
                    )
                },
            )
            disconnectAndRetryWithChange(
                first = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        role = "writer",
                    )
                },
                changed = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        role = "reviewer",
                    )
                },
            )
            disconnectAndRetryWithChange(
                first = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        documents = emptyList(),
                    )
                },
                changed = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        documents = listOf(NewSessionDraftDocument(id = "art-1", title = "Plan")),
                    )
                },
            )
            disconnectAndRetryWithChange(
                first = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        pluginMentions = emptyList(),
                    )
                },
                changed = {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Go",
                        pluginMentions = listOf(
                            PluginMentionRef(
                                pluginId = "p1",
                                source = "issues",
                                item = "2452",
                                word = "issue-2452",
                                name = "Issue 2452",
                            ),
                        ),
                    )
                },
            )
        } finally {
            computer.stop()
        }
    }

    @Test
    fun `new session keeps uploaded attachments on disconnect and reuses them by pending id`() = runBlocking {
        val computer = CreateHost("Studio", 3)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val storage = MemoryAttachmentStorage()
            // Two staged attachments with the same filename must be tracked by pending item id.
            val item1 = storage.stage(id = "local-1", name = "shot.png", bytes = byteArrayOf(1))
            val item2 = storage.stage(id = "local-2", name = "shot.png", bytes = byteArrayOf(2))
            val items = listOf(item1, item2)
            val controller = NewSessionAttachmentsController(
                scope = scope,
                storage = storage,
                ioDispatcher = Dispatchers.Unconfined,
                initial = items,
            )
            val uploaded = NewSessionUploadedAttachments()

            // Try 1: disconnect after sending -> attachments stay on host.
            // Try 2: retry while still offline -> attachments STILL stay on host and requestId is kept.
            // Try 3: online retry -> reuses remote attachments without re-uploading, same requestId.
            computer.nextCreateErrors.addLast(dropped)
            computer.nextCreateErrors.addLast(offline)

            assertTrue(
                runCatching {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Check screenshots",
                        pendingAttachments = items,
                        attachmentsController = controller,
                        uploadedAttachments = uploaded,
                    )
                }.isFailure,
            )
            assertEquals(listOf("shot.png", "shot.png"), computer.uploadedNames)
            assertTrue(computer.removedAttachments.isEmpty())

            assertTrue(
                runCatching {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Check screenshots",
                        pendingAttachments = items,
                        attachmentsController = controller,
                        uploadedAttachments = uploaded,
                    )
                }.isFailure,
            )
            assertEquals(2, computer.uploadedNames.size)
            assertTrue(computer.removedAttachments.isEmpty())

            val created = createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Check screenshots",
                pendingAttachments = items,
                attachmentsController = controller,
                uploadedAttachments = uploaded,
            )

            assertEquals("session-1", created.id)
            assertEquals(1, computer.createdCount)
            assertEquals(2, computer.uploadedNames.size)
            assertTrue(computer.removedAttachments.isEmpty())
            assertEquals(3, computer.createIds.size)
            assertEquals(computer.createIds[0], computer.createIds[1])
            assertEquals(computer.createIds[0], computer.createIds[2])
            assertEquals(computer.createParams[0]["prompt"], computer.createParams[2]["prompt"])
        } finally {
            scope.cancel()
            computer.stop()
        }
    }

    @Test
    fun `new session deletes uploaded attachments on refusal, edit, host switch, or leaving`() = runBlocking {
        val computer = CreateHost("Studio", 4)
        val other = CreateHost("Mini", 5)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val storage = MemoryAttachmentStorage()
            val controller = NewSessionAttachmentsController(
                scope = scope,
                storage = storage,
                ioDispatcher = Dispatchers.Unconfined,
            )

            // 1) Host refusal removes the uploaded attachment; retry re-uploads with a new requestId.
            val item1 = storage.stage(id = "local-1", name = "doc.png")
            val uploaded1 = NewSessionUploadedAttachments()
            computer.nextCreateErrors.addLast(refused)
            assertTrue(
                runCatching {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Inspect",
                        pendingAttachments = listOf(item1),
                        attachmentsController = controller,
                        uploadedAttachments = uploaded1,
                    )
                }.isFailure,
            )
            assertEquals(listOf("att-1"), computer.removedAttachments)
            createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Inspect",
                pendingAttachments = listOf(item1),
                attachmentsController = controller,
                uploadedAttachments = uploaded1,
            )
            assertEquals(2, computer.uploadedNames.size)
            assertNotEquals(computer.createIds[0], computer.createIds[1])

            // 2) Replacing attachment with a new pending id (even with the same filename) deletes the old upload.
            val item2 = storage.stage(id = "local-2", name = "doc.png")
            val item3 = storage.stage(id = "local-3", name = "doc.png")
            val uploaded2 = NewSessionUploadedAttachments()
            computer.nextCreateErrors.addLast(dropped)
            runCatching {
                createNewSessionOnce(
                    host = computer.host,
                    agentId = "codex",
                    projectPath = "/work/app",
                    promptText = "Inspect",
                    pendingAttachments = listOf(item2),
                    attachmentsController = controller,
                    uploadedAttachments = uploaded2,
                )
            }
            val idBeforeEdit = computer.createIds.last()
            uploaded2.onStagedItemsChanged(listOf(item3.id))
            assertTrue("att-3" in computer.removedAttachments)
            createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Inspect",
                pendingAttachments = listOf(item3),
                attachmentsController = controller,
                uploadedAttachments = uploaded2,
            )
            assertNotEquals(idBeforeEdit, computer.createIds.last())

            // 3) Switching host deletes the kept remote upload.
            val uploaded3 = NewSessionUploadedAttachments()
            computer.nextCreateErrors.addLast(dropped)
            runCatching {
                createNewSessionOnce(
                    host = computer.host,
                    agentId = "codex",
                    projectPath = "/work/app",
                    promptText = "Switch test",
                    pendingAttachments = listOf(item2),
                    attachmentsController = controller,
                    uploadedAttachments = uploaded3,
                )
            }
            val removedBeforeSwitch = computer.removedAttachments.size
            uploaded3.onHostChanged(other.host.id)
            assertEquals(removedBeforeSwitch + 1, computer.removedAttachments.size)

            // 4) Leaving the page without sending deletes the kept remote upload.
            val uploaded4 = NewSessionUploadedAttachments()
            computer.nextCreateErrors.addLast(dropped)
            runCatching {
                createNewSessionOnce(
                    host = computer.host,
                    agentId = "codex",
                    projectPath = "/work/app",
                    promptText = "Leave test",
                    pendingAttachments = listOf(item2),
                    attachmentsController = controller,
                    uploadedAttachments = uploaded4,
                )
            }
            val removedBeforeDispose = computer.removedAttachments.size
            uploaded4.dispose()
            assertEquals(removedBeforeDispose + 1, computer.removedAttachments.size)
        } finally {
            scope.cancel()
            other.stop()
            computer.stop()
        }
    }

    @Test
    fun `new sub-session reuses requestId after disconnect and rotates on refusal or edit`() = runBlocking {
        val computer = CreateHost("Studio", 6)
        try {
            // Disconnect then retry with changed auto-resolved options and provider -> same requestId.
            computer.nextCreateErrors.addLast(dropped)
            val err = runCatching {
                createSubSessionOnce(
                    host = computer.host,
                    agentId = "claude-code",
                    projectPath = "/work/app",
                    options = mapOf("mode" to ConfigValue.Text("ask")),
                    pickedOptions = emptyMap(),
                    promptText = "Investigate logs",
                    parentId = "parent-1",
                    provider = SessionProviderArg.Provider(providerA),
                )
            }.exceptionOrNull()
            assertEquals(
                "Studio didn't answer, so the message may have arrived.",
                computer.host.sendFailureWords(err!!),
            )
            val created = createSubSessionOnce(
                host = computer.host,
                agentId = "claude-code",
                projectPath = "/work/app",
                options = mapOf("mode" to ConfigValue.Text("full")),
                pickedOptions = emptyMap(),
                promptText = "Investigate logs",
                parentId = "parent-1",
                provider = null,
            )
            assertEquals("session-1", created.id)
            assertEquals(1, computer.createdCount)
            assertEquals(2, computer.createIds.size)
            assertEquals(computer.createIds[0], computer.createIds[1])

            // Refusal rotates requestId on retry.
            computer.nextCreateErrors.addLast(refused)
            runCatching {
                createSubSessionOnce(
                    host = computer.host,
                    agentId = "claude-code",
                    projectPath = "/work/app",
                    promptText = "Second sub",
                    parentId = "parent-1",
                )
            }
            val refusedId = computer.createIds.last()
            createSubSessionOnce(
                host = computer.host,
                agentId = "claude-code",
                projectPath = "/work/app",
                promptText = "Second sub",
                parentId = "parent-1",
            )
            assertNotEquals(refusedId, computer.createIds.last())

            // Changing 1 char of prompt rotates requestId after disconnect.
            computer.nextCreateErrors.addLast(dropped)
            runCatching {
                createSubSessionOnce(
                    host = computer.host,
                    agentId = "claude-code",
                    projectPath = "/work/app",
                    promptText = "Check log",
                    parentId = "parent-1",
                )
            }
            val beforePromptEdit = computer.createIds.last()
            createSubSessionOnce(
                host = computer.host,
                agentId = "claude-code",
                projectPath = "/work/app",
                promptText = "Check logs",
                parentId = "parent-1",
            )
            assertNotEquals(beforePromptEdit, computer.createIds.last())

            // Changing user-picked mode rotates requestId after disconnect.
            computer.nextCreateErrors.addLast(dropped)
            runCatching {
                createSubSessionOnce(
                    host = computer.host,
                    agentId = "claude-code",
                    projectPath = "/work/app",
                    pickedOptions = mapOf("mode" to ConfigValue.Text("ask")),
                    promptText = "Check mode",
                    parentId = "parent-1",
                )
            }
            val beforeModeEdit = computer.createIds.last()
            createSubSessionOnce(
                host = computer.host,
                agentId = "claude-code",
                projectPath = "/work/app",
                pickedOptions = mapOf("mode" to ConfigValue.Text("full")),
                promptText = "Check mode",
                parentId = "parent-1",
            )
            assertNotEquals(beforeModeEdit, computer.createIds.last())
        } finally {
            computer.stop()
        }
    }

    @Test
    fun `delegate uses target host sendOnce, keeps requestId and delegationId on retry, and rotates on refusal or edit`() =
        runBlocking {
            val origin = CreateHost("MacBook", 7)
            val dest = CreateHost("Studio", 8)
            try {
                // Disconnect on target host: error names target host, nothing recorded on origin yet.
                dest.nextCreateErrors.addLast(dropped)
                val err = runCatching {
                    delegateViaCreateSession(
                        originHost = origin.host,
                        originOnline = { true },
                        sessionId = "s-origin",
                        destHost = dest.host,
                        destHostName = "Studio",
                        destHostPlatform = "darwin",
                        agentId = "codex",
                        agentName = "Codex",
                        projectPath = "/work/app",
                        projectName = "app",
                        promptText = "Continue work",
                        sessionTitle = "Feature work",
                        separateWorktree = false,
                    )
                }.exceptionOrNull()
                assertEquals(
                    "Studio didn't answer, so the message may have arrived.",
                    dest.host.sendFailureWords(err!!),
                )
                assertTrue(origin.delegationCalls.isEmpty())
                assertTrue(origin.createIds.isEmpty())

                // Retry reuses the exact same requestId on dest and records one delegation with delegationId == requestId.
                val started = delegateViaCreateSession(
                    originHost = origin.host,
                    originOnline = { true },
                    sessionId = "s-origin",
                    destHost = dest.host,
                    destHostName = "Studio",
                    destHostPlatform = "darwin",
                    agentId = "codex",
                    agentName = "Codex",
                    projectPath = "/work/app",
                    projectName = "app",
                    promptText = "Continue work",
                    sessionTitle = "Feature work",
                    separateWorktree = false,
                )
                assertEquals("session-1", started.id)
                assertEquals(1, dest.createdCount)
                assertEquals(2, dest.createIds.size)
                assertEquals(dest.createIds[0], dest.createIds[1])
                assertEquals(1, origin.delegationCalls.size)
                assertEquals(dest.createIds[0], origin.delegationCalls.single().str("delegationId"))
                assertEquals(started.id, origin.delegationCalls.single().str("targetSessionId"))

                // Refusal on target host rotates requestId on retry.
                dest.nextCreateErrors.addLast(refused)
                runCatching {
                    delegateViaCreateSession(
                        originHost = origin.host,
                        originOnline = { true },
                        sessionId = "s-origin",
                        destHost = dest.host,
                        destHostName = "Studio",
                        destHostPlatform = "darwin",
                        agentId = "codex",
                        agentName = "Codex",
                        projectPath = "/work/app",
                        projectName = "app",
                        promptText = "Another handoff",
                        sessionTitle = "Feature work",
                        separateWorktree = false,
                    )
                }
                val refusedId = dest.createIds.last()
                delegateViaCreateSession(
                    originHost = origin.host,
                    originOnline = { true },
                    sessionId = "s-origin",
                    destHost = dest.host,
                    destHostName = "Studio",
                    destHostPlatform = "darwin",
                    agentId = "codex",
                    agentName = "Codex",
                    projectPath = "/work/app",
                    projectName = "app",
                    promptText = "Another handoff",
                    sessionTitle = "Feature work",
                    separateWorktree = false,
                )
                assertNotEquals(refusedId, dest.createIds.last())
                assertEquals(dest.createIds.last(), origin.delegationCalls.last().str("delegationId"))

                // Changing 1 char of prompt rotates requestId after disconnect.
                dest.nextCreateErrors.addLast(dropped)
                runCatching {
                    delegateViaCreateSession(
                        originHost = origin.host,
                        originOnline = { true },
                        sessionId = "s-origin",
                        destHost = dest.host,
                        destHostName = "Studio",
                        destHostPlatform = "darwin",
                        agentId = "codex",
                        agentName = "Codex",
                        projectPath = "/work/app",
                        projectName = "app",
                        promptText = "Carry note",
                        sessionTitle = "Feature work",
                        separateWorktree = true,
                    )
                }
                val beforeEdit = dest.createIds.last()
                delegateViaCreateSession(
                    originHost = origin.host,
                    originOnline = { true },
                    sessionId = "s-origin",
                    destHost = dest.host,
                    destHostName = "Studio",
                    destHostPlatform = "darwin",
                    agentId = "codex",
                    agentName = "Codex",
                    projectPath = "/work/app",
                    projectName = "app",
                    promptText = "Carry notes",
                    sessionTitle = "Feature work",
                    separateWorktree = true,
                )
                assertNotEquals(beforeEdit, dest.createIds.last())
            } finally {
                origin.stop()
                dest.stop()
            }
        }

    private class FakeGitFormState {
        var worktree = WorktreeChoice()
        var worktreeSettings = ProjectWorktreeSettings()
        var branchList: BranchList? = null
        var gitStatus: GitStatus? = null
        var loadingBranches = false
        var gitTarget: NewSessionGitTarget? = null

        fun resetGitState() {
            worktree = WorktreeChoice()
            worktreeSettings = ProjectWorktreeSettings()
            branchList = null
            gitStatus = null
        }

        suspend fun sync(host: HostModel, projectPath: String?, isOnline: Boolean) {
            syncNewSessionGitMetadata(
                host = host,
                projectPath = projectPath,
                isOnline = isOnline,
                previousTarget = gitTarget,
                onTargetChanged = { gitTarget = it },
                resetGitState = ::resetGitState,
                onLoadingChanged = { loadingBranches = it },
                onWorktreeSettings = { worktreeSettings = it },
                onGitStatus = { gitStatus = it },
                onBranchList = { branchList = it },
                currentWorktree = { worktree },
                onWorktree = { worktree = it },
            )
        }
    }

    @Test
    fun `new session keeps worktree selection across offline and reconnect and reuses requestId`() = runBlocking {
        val computer = CreateHost("Studio", 9)
        try {
            computer.branchByProject["/work/app"] = "main"
            val git = FakeGitFormState()
            git.sync(computer.host, "/work/app", isOnline = true)
            assertEquals("main", git.worktree.base)
            assertFalse(git.worktree.basePicked)

            // 1) Manually picked worktree base and branch survive offline -> online reconnect.
            git.worktree = git.worktree.copy(
                picked = true,
                base = "release",
                customSlug = "fix-2452",
                basePicked = true,
            )
            fun buildWorktree(): NewWorktree {
                val base = requireNotNull(git.worktree.base)
                val branch = BranchName.named(git.worktree.customSlug, git.worktreeSettings.branchTemplate)
                return NewWorktree(base = base, branch = branch)
            }

            computer.nextCreateErrors.addLast(dropped)
            assertTrue(
                runCatching {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Work in tree",
                        worktree = buildWorktree(),
                        pickedWorktreeBase = git.worktree.base.takeIf { git.worktree.basePicked },
                    )
                }.isFailure,
            )

            // Disconnect flips isOnline to false: user's worktree choice stays untouched.
            git.sync(computer.host, "/work/app", isOnline = false)
            assertEquals(true, git.worktree.picked)
            assertEquals("release", git.worktree.base)
            assertEquals("fix-2452", git.worktree.customSlug)
            assertTrue(git.worktree.basePicked)

            // Reconnect refreshes branches (HEAD changed to develop), without overriding manual base.
            computer.branchByProject["/work/app"] = "develop"
            git.sync(computer.host, "/work/app", isOnline = true)
            assertEquals(true, git.worktree.picked)
            assertEquals("release", git.worktree.base)
            assertEquals("fix-2452", git.worktree.customSlug)
            assertTrue(git.worktree.basePicked)
            assertEquals("develop", git.gitStatus?.head?.branch)

            val created = createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Work in tree",
                worktree = buildWorktree(),
                pickedWorktreeBase = git.worktree.base.takeIf { git.worktree.basePicked },
            )
            assertEquals("session-1", created.id)
            assertEquals(1, computer.createdCount)
            assertEquals(2, computer.createIds.size)
            assertEquals(computer.createIds[0], computer.createIds[1])
            assertEquals("release", computer.createParams[1]["worktree"]?.jsonObject?.str("base"))
            assertEquals("yuyu/fix-2452", computer.createParams[1]["worktree"]?.jsonObject?.str("branch"))

            // 2) Auto-filled base updates on reconnect, keeps worktree picked & custom branch, and reuses requestId.
            git.worktree = WorktreeChoice(
                picked = true,
                base = "develop",
                customSlug = "auto-base",
                basePicked = false,
            )
            computer.nextCreateErrors.addLast(dropped)
            assertTrue(
                runCatching {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Auto base retry",
                        worktree = buildWorktree(),
                        pickedWorktreeBase = git.worktree.base.takeIf { git.worktree.basePicked },
                    )
                }.isFailure,
            )
            val idBeforeOffline = computer.createIds.last()
            git.sync(computer.host, "/work/app", isOnline = false)
            assertEquals(true, git.worktree.picked)
            assertEquals("develop", git.worktree.base)

            computer.branchByProject["/work/app"] = "main"
            git.sync(computer.host, "/work/app", isOnline = true)
            assertEquals(true, git.worktree.picked)
            assertEquals("main", git.worktree.base)
            assertFalse(git.worktree.basePicked)

            createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Auto base retry",
                worktree = buildWorktree(),
                pickedWorktreeBase = git.worktree.base.takeIf { git.worktree.basePicked },
            )
            assertEquals(idBeforeOffline, computer.createIds.last())

            // 3) Default worktree from computer setting (picked == null) reuses requestId when branch changes across reconnect.
            git.resetGitState()
            computer.branchByProject["/work/app"] = "develop"
            git.sync(computer.host, "/work/app", isOnline = true)
            assertNull(git.worktree.picked)
            assertEquals("develop", git.worktree.base)
            val defaultInWorktree = NewSessionWorkspace.inWorktree(
                picked = git.worktree.picked,
                project = null,
                computer = "worktree",
                remembered = false,
            )
            assertTrue(defaultInWorktree)
            val firstDefaultWorktree = newSessionWorktree(
                inWorktree = defaultInWorktree,
                choice = git.worktree,
                branch = null,
                knownStatus = git.gitStatus,
                readStatus = { error("status already loaded") },
            )
            assertEquals(NewWorktree(base = "develop", branch = null), firstDefaultWorktree)
            computer.nextCreateErrors.addLast(dropped)
            assertTrue(
                runCatching {
                    createNewSessionOnce(
                        host = computer.host,
                        agentId = "codex",
                        projectPath = "/work/app",
                        promptText = "Default worktree retry",
                        worktree = firstDefaultWorktree,
                        pickedWorktreeBase = git.worktree.base.takeIf { git.worktree.basePicked },
                    )
                }.isFailure,
            )
            val defaultRetryId = computer.createIds.last()
            git.sync(computer.host, "/work/app", isOnline = false)
            assertNull(git.worktree.picked)

            computer.branchByProject["/work/app"] = "release-2"
            git.sync(computer.host, "/work/app", isOnline = true)
            assertNull(git.worktree.picked)
            assertEquals("release-2", git.worktree.base)
            val secondDefaultWorktree = newSessionWorktree(
                inWorktree = defaultInWorktree,
                choice = git.worktree,
                branch = null,
                knownStatus = git.gitStatus,
                readStatus = { error("status already loaded") },
            )
            assertEquals(NewWorktree(base = "release-2", branch = null), secondDefaultWorktree)
            createNewSessionOnce(
                host = computer.host,
                agentId = "codex",
                projectPath = "/work/app",
                promptText = "Default worktree retry",
                worktree = secondDefaultWorktree,
                pickedWorktreeBase = git.worktree.base.takeIf { git.worktree.basePicked },
            )
            assertEquals(defaultRetryId, computer.createIds.last())
            assertEquals("release-2", computer.createParams.last()["worktree"]?.jsonObject?.str("base"))
        } finally {
            computer.stop()
        }
    }

    @Test
    fun `new session clears worktree state when switching project, clearing project, or switching host`() =
        runBlocking {
            val studio = CreateHost("Studio", 10)
            val mini = CreateHost("Mini", 11)
            try {
                studio.branchByProject["/work/a"] = "branch-a"
                studio.branchByProject["/work/b"] = "branch-b"
                mini.branchByProject["/work/b"] = "mini-b"
                val git = FakeGitFormState()

                git.sync(studio.host, "/work/a", isOnline = true)
                git.worktree = git.worktree.copy(picked = true, customSlug = "only-a")
                assertEquals("branch-a", git.worktree.base)

                // Switching from project A to project B online clears A's worktree and loads B's branch.
                git.sync(studio.host, "/work/b", isOnline = true)
                assertNull(git.worktree.picked)
                assertEquals("", git.worktree.customSlug)
                assertEquals("branch-b", git.worktree.base)
                assertFalse(git.worktree.basePicked)

                // Switching host (even with the same project path) clears worktree and loads target host's branch.
                git.worktree = git.worktree.copy(picked = true, base = "picked-b", basePicked = true)
                git.sync(mini.host, "/work/b", isOnline = true)
                assertNull(git.worktree.picked)
                assertEquals("mini-b", git.worktree.base)
                assertFalse(git.worktree.basePicked)

                // Clearing project (no project) resets git state even while offline.
                git.worktree = git.worktree.copy(picked = true, customSlug = "scratch")
                git.sync(mini.host, null, isOnline = false)
                assertNull(git.worktree.picked)
                assertNull(git.worktree.base)
                assertNull(git.gitStatus)
                assertNull(git.branchList)
            } finally {
                studio.stop()
                mini.stop()
            }
        }
}
