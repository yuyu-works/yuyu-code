package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.android.ui.composer.resolveComposerTightestLimitWindow
import com.anzhiyu.yuyucode.android.ui.composer.shouldDismissPendingModelRepick
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.showingPendingModel
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class SessionPendingConfigOptionTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    private fun sampleHost(channel: FixtureChannel): HostModel = HostModel(
        knownHost = KnownHost(
            name = "WorkPC",
            publicKey = ByteArray(32) { 7 },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )

    private fun agyModeOption(
        value: String = "default",
        pending: ConfigOption.Pending? = null,
    ): ConfigOption = ConfigOption(
        id = "mode",
        name = "Permission mode",
        category = ConfigOption.Category.MODE,
        type = "select",
        value = ConfigValue.Text(value),
        choices = listOf(
            ConfigOption.Choice("default", "Default"),
            ConfigOption.Choice("auto", "Auto"),
            ConfigOption.Choice("dangerously-skip-permissions", "Full access"),
        ),
        pending = pending,
    )

    private fun snapshotJson(
        sessionId: String,
        seq: Int,
        status: SessionStatus,
        mode: ConfigOption,
    ): JsonObject {
        val view = SessionView(
            id = sessionId,
            agentId = "antigravity",
            projectPath = "/work/demo",
            status = status,
            title = "AGY Session",
            config = listOf(mode),
        )
        return buildJsonObject {
            put("session", YuyuJson.encodeToJsonElement(view))
            put("entries", buildJsonArray {})
            put("seq", seq)
        }
    }

    @Test
    fun `retains host pending mode across snapshot refresh, deduplicates same pending pick, and supports cancel`() = runBlocking {
        var currentSeq = 1
        var currentMode = agyModeOption(value = "default", pending = null)
        var setCalls = 0
        val requestedValues = mutableListOf<String?>()

        val channel = FixtureChannel()
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-agy", currentSeq, SessionStatus.RUNNING, currentMode) }
            .handle("sessions.snapshot") { snapshotJson("s-agy", currentSeq, SessionStatus.RUNNING, currentMode) }
            .handle("sessions.setConfigOption") { params ->
                setCalls += 1
                val chosen = params.str("value")
                requestedValues.add(chosen)
                currentSeq += 1
                currentMode = when (chosen) {
                    "dangerously-skip-permissions" -> agyModeOption(
                        value = "default",
                        pending = ConfigOption.Pending(
                            value = "dangerously-skip-permissions",
                            wait = ConfigOption.PendingWait.TURN,
                        ),
                    )
                    else -> agyModeOption(value = chosen ?: "default", pending = null)
                }
                JsonNull
            }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            val model = host.sessionModel("s-agy")
            model.open()

            // Switching to Full access while AGY runs keeps host-reported pending instead of reverting.
            model.setConfigOption("mode", ConfigValue.Text("dangerously-skip-permissions"))
            assertEquals(1, setCalls)
            assertTrue(model.state.value.pendingConfigPicks.isEmpty())
            val afterPick = model.state.value.configOptions.single()
            assertEquals(ConfigValue.Text("default"), afterPick.value)
            assertEquals(
                ConfigOption.Pending("dangerously-skip-permissions", ConfigOption.PendingWait.TURN),
                afterPick.pending,
            )
            assertEquals("Full access", afterPick.pendingValueName)
            assertNull(host.state.value.actionError)

            // Re-picking the already-pending target is a no-op and does not fire a duplicate RPC.
            model.setConfigOption("mode", ConfigValue.Text("dangerously-skip-permissions"))
            assertEquals(1, setCalls)

            // Live session.update patches advance wait state and settle once the turn ends.
            currentSeq += 1
            val restartingMode = agyModeOption(
                value = "default",
                pending = ConfigOption.Pending(
                    value = "dangerously-skip-permissions",
                    wait = ConfigOption.PendingWait.RESTARTING,
                ),
            )
            channel.emitEvent(
                "session.patches",
                buildJsonObject {
                    put(
                        "batch",
                        buildJsonObject {
                            put("sessionId", "s-agy")
                            put("first", currentSeq)
                            put("seq", currentSeq)
                            put(
                                "patches",
                                buildJsonArray {
                                    add(
                                        buildJsonObject {
                                            put("op", "session.update")
                                            put(
                                                "changes",
                                                buildJsonObject {
                                                    put("config", YuyuJson.encodeToJsonElement(listOf(restartingMode)))
                                                },
                                            )
                                        },
                                    )
                                },
                            )
                        },
                    )
                },
            )
            assertEquals(
                ConfigOption.PendingWait.RESTARTING,
                model.state.value.configOptions.single().pending?.wait,
            )

            // Cancelling back to the active value dispatches sessions.setConfigOption and clears pending.
            model.setConfigOption("mode", ConfigValue.Text("default"))
            assertEquals(2, setCalls)
            assertEquals(listOf("dangerously-skip-permissions", "default"), requestedValues)
            val afterCancel = model.state.value.configOptions.single()
            assertEquals(ConfigValue.Text("default"), afterCancel.value)
            assertNull(afterCancel.pending)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `surfaces host busy message and localized busy fallback on setConfigOption failure`() = runBlocking {
        var nextError: HostRpcException = HostRpcException(
            code = "busy",
            message = "请先处理当前的确认或提问卡片，再切换完全访问",
        )
        val initialMode = agyModeOption(value = "default", pending = null)

        val channel = FixtureChannel()
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-busy", 1, SessionStatus.AWAITING_PERMISSION, initialMode) }
            .handle("sessions.setConfigOption") { throw nextError }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            val model = host.sessionModel("s-busy")
            model.open()

            // Explicit host busy message is preserved verbatim and optimistic pick is reverted.
            model.setConfigOption("mode", ConfigValue.Text("dangerously-skip-permissions"))
            assertTrue(model.state.value.pendingConfigPicks.isEmpty())
            assertEquals(ConfigValue.Text("default"), model.state.value.configOptions.single().value)
            assertNull(model.state.value.configOptions.single().pending)
            assertEquals("请先处理当前的确认或提问卡片，再切换完全访问", host.state.value.actionError)

            // Blank or bare "busy" error falls back to localized computer-busy copy in EN and ZH.
            host.clearActionError()
            nextError = HostRpcException(code = "busy", message = "")
            model.setConfigOption("mode", ConfigValue.Text("dangerously-skip-permissions"))
            assertEquals(
                "WorkPC is busy with this right now. Try again in a moment.",
                host.state.value.actionError,
            )

            host.clearActionError()
            YuyuStrings.currentLocale = "zh-Hans"
            nextError = HostRpcException(code = "busy", message = "busy")
            model.setConfigOption("mode", ConfigValue.Text("dangerously-skip-permissions"))
            assertEquals(
                "WorkPC 正在处理这件事，请稍后再试。",
                host.state.value.actionError,
            )
        } finally {
            host.stop()
        }
    }

    @Test
    fun `pending model switch keeps composer and Bot label on pending, keeps limits on running model, cancels, settles, and handles rejection`() = runBlocking {
        var currentSeq = 1
        var currentStatus = SessionStatus.RUNNING
        var currentModel = ConfigOption(
            id = "model",
            name = "Model",
            category = ConfigOption.Category.MODEL,
            type = "select",
            value = ConfigValue.Text("claude-sonnet-4-6"),
            choices = listOf(
                ConfigOption.Choice("claude-sonnet-4-6", "Sonnet 4.6"),
                ConfigOption.Choice("claude-opus-4-6", "Opus 4.6"),
            ),
        )
        var currentEffort = ConfigOption(
            id = "thought_level",
            name = "Reasoning",
            category = ConfigOption.Category.THOUGHT_LEVEL,
            type = "select",
            value = ConfigValue.Text("medium"),
            choices = listOf(
                ConfigOption.Choice("medium", "Medium"),
                ConfigOption.Choice("high", "High"),
            ),
        )
        var rejectNext = false
        val sentValues = mutableListOf<String?>()
        var providerCalls = 0

        fun buildSnapshot(): JsonObject {
            val view = SessionView(
                id = "s-model",
                agentId = "claude-code",
                projectPath = "/work/demo",
                status = currentStatus,
                title = "Model Session",
                config = listOf(currentModel, currentEffort),
            )
            return buildJsonObject {
                put("session", YuyuJson.encodeToJsonElement(view))
                put("entries", buildJsonArray {})
                put("seq", currentSeq)
            }
        }

        val channel = FixtureChannel()
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { buildSnapshot() }
            .handle("sessions.snapshot") { buildSnapshot() }
            .handle("sessions.setProvider") {
                providerCalls += 1
                JsonNull
            }
            .handle("sessions.setConfigOption") { params ->
                val value = params.str("value")
                sentValues += value
                if (rejectNext) {
                    throw HostRpcException(code = "busy", message = "Model switch denied")
                }
                currentSeq += 1
                if (value == "claude-opus-4-6") {
                    currentModel = currentModel.copy(
                        value = ConfigValue.Text("claude-sonnet-4-6"),
                        pending = ConfigOption.Pending("claude-opus-4-6", ConfigOption.PendingWait.TURN),
                    )
                    currentEffort = currentEffort.copy(value = ConfigValue.Text("high"))
                } else {
                    currentModel = currentModel.copy(
                        value = ConfigValue.Text("claude-sonnet-4-6"),
                        pending = null,
                    )
                    currentEffort = currentEffort.copy(value = ConfigValue.Text("medium"))
                }
                JsonNull
            }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            val model = host.sessionModel("s-model")
            model.open()

            // 1. Pick Opus while running -> host returns pending Opus + effort High.
            model.setConfigOption("model", ConfigValue.Text("claude-opus-4-6"))
            assertEquals(listOf("claude-opus-4-6"), sentValues)

            val composerOptions = model.state.value.configOptions.showingPendingModel()
            assertEquals(ConfigValue.Text("claude-opus-4-6"), composerOptions[0].value)
            assertEquals("Opus 4.6", composerOptions[0].valueName)
            assertEquals("claude-opus-4-6", composerOptions[0].pending?.value)
            assertEquals(ConfigValue.Text("high"), composerOptions[1].value)

            // Bot composer label follows pending model when showing live session options.
            val bot = BotView(
                id = "bot-1",
                name = "Coder",
                agentId = "claude-code",
                createdAt = 1_000.0,
                updatedAt = 1_000.0,
            )
            assertEquals(
                "Opus 4.6",
                resolveBotActiveModelLabel(bot, model.state.value.configOptions, "Claude Code", "claude-code"),
            )

            // Running session model option and plan limit gauge still track running Sonnet.
            val runningModelOption = model.state.value.configOptions.first { it.category == ConfigOption.Category.MODEL }
            assertEquals(ConfigValue.Text("claude-sonnet-4-6"), runningModelOption.value)
            val agent = AgentStatus(
                id = "claude-code",
                name = "Claude Code",
                state = "ready",
                limits = listOf(
                    PlanLimit(
                        window = "sonnet",
                        label = "Sonnet",
                        usedPercent = 95.0,
                        state = PlanLimit.State.REACHED,
                        models = listOf("claude-sonnet-4-6"),
                    ),
                    PlanLimit(
                        window = "opus",
                        label = "Opus",
                        usedPercent = 10.0,
                        state = PlanLimit.State.OK,
                        models = listOf("claude-opus-4-6"),
                    ),
                ),
            )
            val limitWindow = resolveComposerTightestLimitWindow(
                sessionAgentId = "claude-code",
                pendingSwitchAgentId = null,
                agents = listOf(agent),
                sessionModelOption = runningModelOption,
                summaryModel = "claude-sonnet-4-6",
                agentOptions = emptyList(),
                nowMs = 2_000.0,
            )
            assertEquals("sonnet", limitWindow?.limit?.window)

            // 2. Picking the already-pending model sends nothing via setConfigOption or selectProvider.
            model.setConfigOption("model", ConfigValue.Text("claude-opus-4-6"))
            model.selectProvider(
                ModelPickerProviderSelection(
                    provider = null,
                    protocol = null,
                    modelId = "claude-opus-4-6",
                    modelName = "Opus 4.6",
                ),
            )
            assertEquals(listOf("claude-opus-4-6"), sentValues)
            assertEquals(0, providerCalls)

            // 3. Picking back to running Sonnet sends Sonnet to cancel pending and returns composer to Sonnet.
            model.setConfigOption("model", ConfigValue.Text("claude-sonnet-4-6"))
            assertEquals(listOf("claude-opus-4-6", "claude-sonnet-4-6"), sentValues)
            assertEquals(ConfigValue.Text("claude-sonnet-4-6"), model.state.value.configOptions.showingPendingModel()[0].value)
            assertNull(model.state.value.configOptions[0].pending)

            // 4. Pick Opus again, then turn settles via session.update patch (value=Opus, pending=null) -> stays Opus.
            model.setConfigOption("model", ConfigValue.Text("claude-opus-4-6"))
            assertEquals(ConfigValue.Text("claude-opus-4-6"), model.state.value.configOptions.showingPendingModel()[0].value)
            currentSeq += 1
            currentStatus = SessionStatus.READY
            currentModel = currentModel.copy(value = ConfigValue.Text("claude-opus-4-6"), pending = null)
            channel.emitEvent(
                "session.patches",
                buildJsonObject {
                    put(
                        "batch",
                        buildJsonObject {
                            put("sessionId", "s-model")
                            put("first", currentSeq)
                            put("seq", currentSeq)
                            put(
                                "patches",
                                buildJsonArray {
                                    add(
                                        buildJsonObject {
                                            put("op", "session.update")
                                            put(
                                                "changes",
                                                buildJsonObject {
                                                    put("status", "ready")
                                                    put(
                                                        "config",
                                                        YuyuJson.encodeToJsonElement(listOf(currentModel, currentEffort)),
                                                    )
                                                },
                                            )
                                        },
                                    )
                                },
                            )
                        },
                    )
                },
            )
            assertEquals(ConfigValue.Text("claude-opus-4-6"), model.state.value.configOptions.showingPendingModel()[0].value)
            assertNull(model.state.value.configOptions[0].pending)

            // 5. Host rejects next switch -> reverts to current value and surfaces error reason.
            rejectNext = true
            host.clearActionError()
            model.setConfigOption("model", ConfigValue.Text("claude-sonnet-4-6"))
            assertEquals(ConfigValue.Text("claude-opus-4-6"), model.state.value.configOptions.showingPendingModel()[0].value)
            assertEquals("Model switch denied", host.state.value.actionError)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `model picker only dismisses checked model repick when a pending model switch exists`() {
        val idleModel = ConfigOption(
            id = "model",
            name = "Model",
            category = ConfigOption.Category.MODEL,
            type = "select",
            value = ConfigValue.Text("claude-sonnet-4-6"),
            choices = listOf(
                ConfigOption.Choice("claude-sonnet-4-6", "Sonnet 4.6"),
                ConfigOption.Choice("claude-opus-4-6", "Opus 4.6"),
            ),
        )
        val pendingModel = idleModel.copy(
            pending = ConfigOption.Pending("claude-opus-4-6", ConfigOption.PendingWait.TURN),
        )
        val shownPendingModel = listOf(pendingModel).showingPendingModel().single()

        assertFalse(shouldDismissPendingModelRepick(chosen = true, modelOption = idleModel))
        assertFalse(shouldDismissPendingModelRepick(chosen = true, modelOption = null))
        assertTrue(shouldDismissPendingModelRepick(chosen = true, modelOption = shownPendingModel))
        assertFalse(shouldDismissPendingModelRepick(chosen = false, modelOption = shownPendingModel))
    }
}
