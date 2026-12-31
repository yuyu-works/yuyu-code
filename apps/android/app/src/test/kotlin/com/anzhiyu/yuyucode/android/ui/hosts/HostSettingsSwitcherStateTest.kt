package com.anzhiyu.yuyucode.android.ui.hosts

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.ScanProgress
import com.anzhiyu.yuyucode.kit.model.UsageLogStatus
import com.anzhiyu.yuyucode.kit.model.UsageStatus

class HostSettingsSwitcherStateTest {

    @Test
    fun `reimport requires the same computer connection and log history at confirmation`() {
        val guard = HostSettingsRequestGuard("a")
        val log = UsageLogStatus("agent", listOf("one", "two"), found = true, rows = 10, first = 2.0, last = 8.0)
        val status = UsageStatus(fromComputer = true, logs = listOf(log))
        val request = UsageReimport(guard.beginSave(), 7, log)
        assertTrue(request.matches(guard, 7, status))
        assertTrue(request.matches(guard, 7, status.copy(logs = listOf(log.copy(locations = listOf("two", "one"), syncedAt = 9.0)))))
        assertFalse(request.matches(guard, null, status))
        assertFalse(request.matches(guard, 8, status))
        assertFalse(request.matches(guard, 7, null))
        assertFalse(request.matches(guard, 7, status.copy(unavailable = true)))
        assertFalse(request.matches(guard, 7, status.copy(fromComputer = false)))
        assertFalse(request.matches(guard, 7, status.copy(scanning = ScanProgress(1, 2, 0, 0))))
        assertFalse(request.matches(guard, 7, status.copy(logs = emptyList())))
        for (changed in listOf(
            log.copy(agentId = "other"), log.copy(found = false), log.copy(rows = 11),
            log.copy(first = 3.0), log.copy(last = 9.0), log.copy(locations = listOf("one")),
        )) {
            assertFalse(request.matches(guard, 7, status.copy(logs = listOf(changed))))
        }
        guard.switchTo("b")
        assertFalse(request.matches(guard, 7, status))
        guard.switchTo("a")
        assertFalse(request.matches(guard, 7, status))
    }

    @Test
    fun `single paired computer disables switcher affordance`() {
        val resolution = resolveHostSettingsTarget(
            activeHostId = "host-mac",
            hosts = listOf(
                HostSettingsCandidate("host-mac", "MacBook Pro", "macOS", HostLinkVisual.Online),
            ),
        )

        assertEquals(HostSettingsActiveStatus.ONLINE, resolution.status)
        assertFalse(resolution.canSwitchHost)
        assertFalse(resolution.hasOtherOnlineHost)
        assertEquals(1, resolution.choices.size)
        assertTrue(resolution.choices[0].selected)
        assertTrue(resolution.choices[0].selectable)
        assertNull(resolution.choices[0].disabledReasonKey)
    }

    @Test
    fun `multiple computers list offline and connecting hosts as non-selectable with explicit reasons`() {
        val resolution = resolveHostSettingsTarget(
            activeHostId = "host-mac",
            hosts = listOf(
                HostSettingsCandidate("host-mac", "MacBook Pro", "macOS", HostLinkVisual.Online),
                HostSettingsCandidate("host-linux", "Ubuntu Workstation", "linux", HostLinkVisual.Online),
                HostSettingsCandidate("host-build", "build-01", "linux", HostLinkVisual.Offline),
                HostSettingsCandidate("host-reconn", "Studio Mac", "macOS", HostLinkVisual.Reconnecting),
                HostSettingsCandidate("host-failed", "Lab Box", "linux", HostLinkVisual.Failed),
            ),
        )

        assertEquals(HostSettingsActiveStatus.ONLINE, resolution.status)
        assertTrue(resolution.canSwitchHost)
        assertTrue(resolution.hasOtherOnlineHost)
        assertEquals(listOf("host-mac", "host-linux", "host-build", "host-reconn", "host-failed"), resolution.choices.map { it.hostId })

        val mac = resolution.choices[0]
        assertTrue(mac.selected)
        assertTrue(mac.selectable)
        assertNull(mac.disabledReasonKey)

        val linux = resolution.choices[1]
        assertFalse(linux.selected)
        assertTrue(linux.selectable)
        assertNull(linux.disabledReasonKey)

        val offline = resolution.choices[2]
        assertFalse(offline.selected)
        assertFalse(offline.selectable)
        assertNotNull(offline.disabledReasonKey)
        assertTrue(offline.disabledReasonKey!!.contains("Offline"))

        val reconnecting = resolution.choices[3]
        assertFalse(reconnecting.selected)
        assertFalse(reconnecting.selectable)
        assertNotNull(reconnecting.disabledReasonKey)
        assertTrue(reconnecting.disabledReasonKey!!.contains("Connecting"))

        val failed = resolution.choices[4]
        assertFalse(failed.selected)
        assertFalse(failed.selectable)
        assertNotNull(failed.disabledReasonKey)
        assertTrue(failed.disabledReasonKey!!.contains("Offline"))
    }

    @Test
    fun `active computer going offline mid-session reports OFFLINE and detects other online computers`() {
        val withFallback = resolveHostSettingsTarget(
            activeHostId = "host-mac",
            hosts = listOf(
                HostSettingsCandidate("host-mac", "MacBook Pro", "macOS", HostLinkVisual.Offline),
                HostSettingsCandidate("host-linux", "Ubuntu Workstation", "linux", HostLinkVisual.Online),
            ),
        )
        assertEquals(HostSettingsActiveStatus.OFFLINE, withFallback.status)
        assertTrue(withFallback.canSwitchHost)
        assertTrue(withFallback.hasOtherOnlineHost)
        assertTrue(withFallback.choices[0].selected)
        assertFalse(withFallback.choices[0].selectable)

        val noFallback = resolveHostSettingsTarget(
            activeHostId = "host-mac",
            hosts = listOf(
                HostSettingsCandidate("host-mac", "MacBook Pro", "macOS", HostLinkVisual.Offline),
                HostSettingsCandidate("host-build", "build-01", "linux", HostLinkVisual.Offline),
            ),
        )
        assertEquals(HostSettingsActiveStatus.OFFLINE, noFallback.status)
        assertTrue(noFallback.canSwitchHost)
        assertFalse(noFallback.hasOtherOnlineHost)
    }

    @Test
    fun `active computer removed mid-session allows switching when other hosts remain and disables when empty`() {
        val withRemaining = resolveHostSettingsTarget(
            activeHostId = "host-removed",
            hosts = listOf(
                HostSettingsCandidate("host-linux", "Ubuntu Workstation", "linux", HostLinkVisual.Online),
            ),
        )
        assertEquals(HostSettingsActiveStatus.REMOVED, withRemaining.status)
        assertTrue(withRemaining.canSwitchHost)
        assertTrue(withRemaining.hasOtherOnlineHost)
        assertTrue(withRemaining.choices.none { it.selected })

        val empty = resolveHostSettingsTarget(
            activeHostId = "host-removed",
            hosts = emptyList(),
        )
        assertEquals(HostSettingsActiveStatus.REMOVED, empty.status)
        assertFalse(empty.canSwitchHost)
        assertFalse(empty.hasOtherOnlineHost)
    }

    @Test
    fun `request guard drops stale reads and saves after switching computers and across return visits`() {
        val guard = HostSettingsRequestGuard("host-mac")
        val macLoad1 = guard.beginLoad()
        val macSave1 = guard.beginSave()

        assertTrue(guard.isCurrentLoad(macLoad1))
        assertTrue(guard.isCurrentHost(macSave1))

        // A newer reload on the same host supersedes an older slower load, without dropping saves.
        val macLoad2 = guard.beginLoad()
        assertFalse(guard.isCurrentLoad(macLoad1))
        assertTrue(guard.isCurrentLoad(macLoad2))
        assertTrue(guard.isCurrentHost(macSave1))

        // Switching to the same host is a no-op.
        assertFalse(guard.switchTo("host-mac"))
        assertTrue(guard.isCurrentLoad(macLoad2))
        assertTrue(guard.isCurrentHost(macSave1))

        // Switching to another computer invalidates all earlier loads and saves.
        assertTrue(guard.switchTo("host-linux"))
        assertFalse(guard.isCurrentLoad(macLoad2))
        assertFalse(guard.isCurrentHost(macSave1))
        assertFalse(guard.isCurrentHost("host-mac"))
        assertTrue(guard.isCurrentHost("host-linux"))

        val linuxLoad = guard.beginLoad()
        assertTrue(guard.isCurrentLoad(linuxLoad))

        // Switching back to host-mac advances epoch, so requests from the earlier visit stay invalid.
        assertTrue(guard.switchTo("host-mac"))
        assertFalse(guard.isCurrentLoad(macLoad1))
        assertFalse(guard.isCurrentLoad(macLoad2))
        assertFalse(guard.isCurrentHost(macSave1))
        assertFalse(guard.isCurrentLoad(linuxLoad))
    }

    @Test
    fun `late read and save from previous computer never overwrite or target newly selected computer`() = runTest {
        val gateMacRead = CompletableDeferred<Unit>()
        val gateMacSave = CompletableDeferred<Unit>()

        val macChannel = FixtureChannel()
        macChannel.handle("settings.get") {
            gateMacRead.await()
            YuyuJson.parseToJsonElement("""{ "general": { "sessionTitles": true }, "terminal": { "shellPath": "/bin/zsh" } }""")
        }
        macChannel.handle("settings.update") {
            gateMacSave.await()
            YuyuJson.parseToJsonElement("""{ "general": { "sessionTitles": false }, "terminal": { "shellPath": "/bin/zsh" } }""")
        }

        val linuxChannel = FixtureChannel()
        linuxChannel.respondJson(
            "settings.get",
            """{ "general": { "sessionTitles": false }, "terminal": { "shellPath": "/bin/bash" } }""",
        )

        val macClient = HostClient(macChannel)
        val linuxClient = HostClient(linuxChannel)

        val guard = HostSettingsRequestGuard("host-mac")
        var displayedSettings: HostSettings? = null

        val macLoadTicket = guard.beginLoad()
        val macSaveTicket = guard.beginSave()

        val lateMacRead = async {
            val loaded = macClient.hostSettings()
            if (guard.isCurrentLoad(macLoadTicket)) {
                displayedSettings = loaded
            }
        }
        val lateMacSave = async {
            val saved = macClient.updateHostSettings(HostSettingsPatch().sessionTitles(false))
            if (guard.isCurrentHost(macSaveTicket)) {
                displayedSettings = saved
            }
        }

        // User switches to Linux before Mac's read or save resolves.
        guard.switchTo("host-linux")
        val linuxLoadTicket = guard.beginLoad()
        val linuxLoaded = linuxClient.hostSettings()
        if (guard.isCurrentLoad(linuxLoadTicket)) {
            displayedSettings = linuxLoaded
        }

        // Now Mac's late read and save complete out of order.
        gateMacRead.complete(Unit)
        gateMacSave.complete(Unit)
        lateMacRead.await()
        lateMacSave.await()

        // Displayed settings must stay Linux's values, and Linux never received Mac's settings.update.
        assertEquals("/bin/bash", displayedSettings?.terminal?.shellPath)
        assertEquals(false, displayedSettings?.general?.sessionTitles)
        assertTrue(linuxChannel.recorded.none { it.method == "settings.update" })
        assertTrue(macChannel.recorded.any { it.method == "settings.update" })
    }

    @Test
    fun `switching pinned light-model agent chip does not carry over previous agent model and restores when switched back`() {
        val providerChoice = AgentProviderRouting.encodeProviderModelChoice("prov-1", "gpt-5-mini")
        val fromProvider = PinnedLightModelDraft().withSaved("codex", providerChoice)
        assertEquals("codex", fromProvider.agentId)
        assertEquals("", fromProvider.modelDraft)
        assertEquals(providerChoice, fromProvider.savedModelForSelectedAgent)
        assertEquals(providerChoice, fromProvider.effectiveModelToSave)

        // Switching to another agent must not keep the previous agent's saved provider model.
        val switchedFromProvider = fromProvider.selectAgent("claude-code")
        assertEquals("claude-code", switchedFromProvider.agentId)
        assertEquals("", switchedFromProvider.modelDraft)
        assertEquals("", switchedFromProvider.savedModelForSelectedAgent)
        assertEquals("", switchedFromProvider.effectiveModelToSave)

        // Switching back to the saved agent restores its saved provider model without needing to retype.
        val backToCodex = switchedFromProvider.selectAgent("codex")
        assertEquals("codex", backToCodex.agentId)
        assertEquals("", backToCodex.modelDraft)
        assertEquals(providerChoice, backToCodex.savedModelForSelectedAgent)
        assertEquals(providerChoice, backToCodex.effectiveModelToSave)

        // Same isolation for a plain model ID: switching away clears draft, switching back restores it.
        val fromPlain = PinnedLightModelDraft().withSaved("codex", "gpt-5-mini")
        assertEquals("gpt-5-mini", fromPlain.modelDraft)
        val switchedFromPlain = fromPlain.selectAgent("claude-code")
        assertEquals("", switchedFromPlain.modelDraft)
        assertEquals("", switchedFromPlain.savedModelForSelectedAgent)
        assertEquals("", switchedFromPlain.effectiveModelToSave)
        val restoredPlain = switchedFromPlain.selectAgent("codex")
        assertEquals("gpt-5-mini", restoredPlain.modelDraft)
        assertEquals("gpt-5-mini", restoredPlain.effectiveModelToSave)

        // Typing a draft for the new agent and re-tapping the same chip keeps the draft intact.
        val typed = switchedFromPlain.withDraft("claude-haiku-4-5")
        assertEquals("claude-haiku-4-5", typed.selectAgent("claude-code").effectiveModelToSave)
        val savedNew = typed.withSaved("claude-code", "claude-haiku-4-5")
        assertEquals("", savedNew.selectAgent("codex").effectiveModelToSave)
    }

    @Test
    fun untouchedPinnedDraftFollowsSettingsChanges() {
        val provider = AgentProviderRouting.encodeProviderModelChoice("prov-1", "gpt-5-mini")
        val initial = PinnedLightModelDraft().withSaved("codex", provider)
        val updated = initial.onSettingsChanged(HostSettings.LightModel.Pinned("gemini", "flash"))

        assertEquals("gemini", updated.agentId)
        assertEquals("flash", updated.modelDraft)
        assertEquals("flash", updated.savedModelForSelectedAgent)
        assertFalse(updated.canSave)
        val restored = updated.onSettingsChanged(HostSettings.LightModel.Pinned("codex", provider))
        assertEquals(initial, restored)
    }

    @Test
    fun pinnedDraftKeepsEditsAndComparesAgainstTheLatestSave() {
        val editing = PinnedLightModelDraft().withSaved("codex", "old").withDraft("part")
        val updated = editing.onSettingsChanged(HostSettings.LightModel.Pinned("gemini", "flash"))
        assertEquals("codex", updated.agentId)
        assertEquals("part", updated.modelDraft)
        assertEquals("gemini", updated.savedAgentId)
        assertEquals("flash", updated.savedModel)
        assertTrue(updated.canSave)
        assertFalse(updated.selectAgent("gemini").canSave)
        val onSession = updated.onSettingsChanged(HostSettings.LightModel.Session)
        assertEquals("codex", onSession.agentId)
        assertEquals("part", onSession.modelDraft)
        assertEquals("gemini", onSession.savedAgentId)
        assertEquals("flash", onSession.savedModel)
        assertTrue(onSession.selectAgent("gemini").canSave)

        val echoed = updated.onSettingsChanged(HostSettings.LightModel.Pinned("codex", "part"), saving = true)
        assertEquals("part", echoed.modelDraft)
        assertFalse(echoed.canSave)
        assertEquals(echoed, echoed.committed("codex", "part"))
        // While the save is pending, even typing the previous value is a new edit.
        val reverted = editing.withDraft("old")
            .onSettingsChanged(HostSettings.LightModel.Pinned("codex", "part"), saving = true)
        assertEquals("old", reverted.modelDraft)
        assertTrue(reverted.canSave)

        val typing = echoed.withDraft("partial")
        assertTrue(typing.canSave)
        assertEquals(typing, typing.onSettingsChanged(HostSettings.LightModel.Pinned("codex", "part")))
    }

    @Test
    fun switchingFromSessionToPinnedSelectsTheSavedAgent() {
        val session = PinnedLightModelDraft().onSettingsChanged(HostSettings.LightModel.Session)
        val pinned = session.onSettingsChanged(HostSettings.LightModel.Pinned("codex", "mini"))
        assertEquals("codex", pinned.agentId)
        assertEquals("mini", pinned.modelDraft)
        assertFalse(pinned.canSave)
    }

    @Test
    fun `committing a pinned light-model save preserves newer agent switches and in-flight draft edits`() {
        val initial = PinnedLightModelDraft().withSaved("codex", "gpt-5-mini")

        // Switching agent chip during an in-flight save stays on the new chip without restoring the saved draft.
        val saving = initial.selectAgent("claude-code").withDraft("claude-haiku-4-5")
        val switchedEmptyMidSave = saving.selectAgent("gemini")
        val afterEmptySwitchCommit = switchedEmptyMidSave.committed("claude-code", "claude-haiku-4-5")
        assertEquals("gemini", afterEmptySwitchCommit.agentId)
        assertEquals("", afterEmptySwitchCommit.modelDraft)
        assertEquals("", afterEmptySwitchCommit.savedModelForSelectedAgent)
        assertEquals("", afterEmptySwitchCommit.effectiveModelToSave)

        val switchedWithDraft = switchedEmptyMidSave.withDraft("gemini-2.5-flash")
        val afterDraftSwitchCommit = switchedWithDraft.committed("claude-code", "claude-haiku-4-5")
        assertEquals("gemini", afterDraftSwitchCommit.agentId)
        assertEquals("gemini-2.5-flash", afterDraftSwitchCommit.modelDraft)
        assertEquals("gemini-2.5-flash", afterDraftSwitchCommit.effectiveModelToSave)

        // Switching back to the just-saved agent shows the newly committed model.
        val backToSaved = afterDraftSwitchCommit.selectAgent("claude-code")
        assertEquals("claude-code", backToSaved.agentId)
        assertEquals("claude-haiku-4-5", backToSaved.savedModelForSelectedAgent)
        assertEquals("claude-haiku-4-5", backToSaved.modelDraft)
        assertEquals("claude-haiku-4-5", backToSaved.effectiveModelToSave)

        // Typing further while saving is kept intact when the earlier save returns.
        val editedMidSave = saving.withDraft("claude-sonnet-4-5")
        val afterTypingCommit = editedMidSave.committed("claude-code", "claude-haiku-4-5")
        assertEquals("claude-code", afterTypingCommit.agentId)
        assertEquals("claude-sonnet-4-5", afterTypingCommit.modelDraft)
        assertEquals("claude-haiku-4-5", afterTypingCommit.savedModelForSelectedAgent)
        assertEquals("claude-sonnet-4-5", afterTypingCommit.effectiveModelToSave)
    }

    @Test
    fun returningToSavedAgentAfterHostLeavesPinnedAllowsSavingPlainAndProviderModels() {
        val models = listOf(
            "gpt-5-mini",
            AgentProviderRouting.encodeProviderModelChoice("p1", "gpt-5-mini"),
        )
        for (model in models) {
            val loaded = PinnedLightModelDraft().withHostLightModel(HostSettings.LightModel.Pinned("codex", model))
            assertFalse(loaded.canSave)

            val onOtherAgent = loaded.selectAgent("claude-code")
            assertEquals("", onOtherAgent.effectiveModelToSave)
            assertFalse(onOtherAgent.canSave)

            val onSmall = onOtherAgent
                .committed(HostSettings.LightModel.Small)
                .onSettingsChanged(HostSettings.LightModel.Small)
            assertEquals("codex", onSmall.savedAgentId)
            assertEquals(model, onSmall.savedModel)
            assertFalse(onSmall.canSave)

            // Re-entering Pinned while still on claude-code with an empty draft does not save;
            // tapping back to codex restores the remembered model and enables Save.
            val backOnCodex = onSmall.selectAgent("codex")
            assertEquals(model, backOnCodex.effectiveModelToSave)
            assertEquals(PinnedLightModelDraft.draftForSavedModel(model), backOnCodex.modelDraft)
            assertTrue(backOnCodex.canSave)

            val saved = backOnCodex.committed(HostSettings.LightModel.Pinned("codex", model))
            assertFalse(saved.canSave)

            val reloadedAsSession = saved.withHostLightModel(HostSettings.LightModel.Session)
            assertEquals(model, reloadedAsSession.effectiveModelToSave)
            assertTrue(reloadedAsSession.canSave)
            assertFalse(reloadedAsSession.onSettingsChanged(HostSettings.LightModel.Pinned("codex", model)).canSave)
        }
    }

    @Test
    fun pendingPinnedSaveKeepsDraftWhenRemotePushArrivesBeforeReply() {
        val restoring = PinnedLightModelDraft()
            .withSaved("codex", "gpt-5-mini")
            .committed(HostSettings.LightModel.Small)
        assertTrue(restoring.canSave)

        val afterPinnedPush = restoring.onSettingsChanged(
            HostSettings.LightModel.Pinned("gemini", "flash"),
            saving = true,
        )
        assertEquals("codex", afterPinnedPush.agentId)
        assertEquals("gpt-5-mini", afterPinnedPush.modelDraft)
        assertEquals("gemini", afterPinnedPush.savedAgentId)
        assertEquals("flash", afterPinnedPush.savedModel)
        assertTrue(afterPinnedPush.canSave)

        val afterSmallPush = restoring.onSettingsChanged(HostSettings.LightModel.Small, saving = true)
        assertEquals("codex", afterSmallPush.agentId)
        assertEquals("gpt-5-mini", afterSmallPush.modelDraft)
        assertTrue(afterSmallPush.canSave)

        val committed = afterPinnedPush.committed(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals("codex", committed.agentId)
        assertEquals("gpt-5-mini", committed.modelDraft)
        assertEquals("codex", committed.savedAgentId)
        assertEquals("gpt-5-mini", committed.savedModel)
        assertFalse(committed.canSave)
    }

    @Test
    fun autoSelectedPinnedAgentStillFollowsHostUntilUserEdits() {
        val initial = PinnedLightModelDraft().withHostLightModel(HostSettings.LightModel.Small)
        val peeked = initial.selectDefaultAgent("claude-code")
        assertEquals("claude-code", peeked.agentId)
        assertEquals("", peeked.modelDraft)
        assertFalse(peeked.canSave)

        // Leaving Pinned without typing keeps the auto-selected chip untouched so remote Pinned updates follow.
        val backToSmall = peeked
            .committed(HostSettings.LightModel.Small)
            .onSettingsChanged(HostSettings.LightModel.Small)
        val synced = backToSmall.onSettingsChanged(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals("codex", synced.agentId)
        assertEquals("gpt-5-mini", synced.modelDraft)
        assertEquals("codex", synced.savedAgentId)
        assertEquals("gpt-5-mini", synced.savedModel)
        assertFalse(synced.canSave)

        // Staying on the empty auto-selected Pinned view also follows remote Pinned updates.
        val syncedInPlace = peeked.onSettingsChanged(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals(synced, syncedInPlace)

        // Manually tapping another chip or confirming the default chip prevents overwriting.
        val pickedOther = peeked.selectAgent("gemini")
            .onSettingsChanged(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals("gemini", pickedOther.agentId)
        assertEquals("", pickedOther.modelDraft)
        assertEquals("codex", pickedOther.savedAgentId)
        assertEquals("gpt-5-mini", pickedOther.savedModel)

        val confirmedDefault = peeked.selectAgent("claude-code")
            .onSettingsChanged(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals("claude-code", confirmedDefault.agentId)
        assertEquals("", confirmedDefault.modelDraft)

        // Typing into the auto-selected draft prevents overwriting until saved.
        val typed = peeked.withDraft("claude-haiku-4-5")
        val afterTypedPush = typed.onSettingsChanged(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals("claude-code", afterTypedPush.agentId)
        assertEquals("claude-haiku-4-5", afterTypedPush.modelDraft)
        assertTrue(afterTypedPush.canSave)

        val savedThenSynced = typed
            .committed(HostSettings.LightModel.Pinned("claude-code", "claude-haiku-4-5"))
            .onSettingsChanged(HostSettings.LightModel.Pinned("codex", "gpt-5-mini"))
        assertEquals("codex", savedThenSynced.agentId)
        assertEquals("gpt-5-mini", savedThenSynced.modelDraft)
        assertFalse(savedThenSynced.canSave)
    }

    @Test
    fun whitespaceAroundSavedModelStaysUntouchedAndMatchesCanSave() {
        val paddedPlain = PinnedLightModelDraft()
            .withSaved("codex", "gpt-5-mini")
            .withDraft(" gpt-5-mini ")
        assertFalse(paddedPlain.canSave)
        val syncedPlain = paddedPlain.onSettingsChanged(HostSettings.LightModel.Pinned("gemini", "flash"))
        assertEquals("gemini", syncedPlain.agentId)
        assertEquals("flash", syncedPlain.modelDraft)
        assertFalse(syncedPlain.canSave)

        val provider = AgentProviderRouting.encodeProviderModelChoice("p1", "gpt-5-mini")
        val paddedProvider = PinnedLightModelDraft()
            .withSaved("codex", provider)
            .withDraft("   ")
        assertFalse(paddedProvider.canSave)
        val syncedProvider = paddedProvider.onSettingsChanged(HostSettings.LightModel.Pinned("gemini", "flash"))
        assertEquals("gemini", syncedProvider.agentId)
        assertEquals("flash", syncedProvider.modelDraft)
        assertFalse(syncedProvider.canSave)
    }

    @Test
    fun `applyStartModeSelection ignores tapping the already selected mode including Follow and Full access`() {
        var calls = 0
        applyStartModeSelection(currentMode = null, chosenValue = null) { calls += 1 }
        applyStartModeSelection(currentMode = "bypassPermissions", chosenValue = "bypassPermissions") { calls += 1 }
        applyStartModeSelection(currentMode = "auto", chosenValue = "auto") { calls += 1 }
        assertEquals(0, calls)

        applyStartModeSelection(currentMode = null, chosenValue = "auto") { calls += 1 }
        applyStartModeSelection(currentMode = "auto", chosenValue = null) { calls += 1 }
        applyStartModeSelection(currentMode = "default", chosenValue = "bypassPermissions") { calls += 1 }
        assertEquals(3, calls)
    }
}
