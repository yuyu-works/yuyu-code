package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class FleetPreferencesTest {
    @Test
    fun preservesAutomaticRestartsAndLeavesManualModesAloneWhenTurningOff() {
        for (mode in listOf("restart", "download")) {
            assertNull(HostSettings.Updates(mode).automaticPatch(true))
            assertEquals(HostSettingsPatch().automaticUpdates("notify"), HostSettings.Updates(mode).automaticPatch(false))
        }
        for (mode in listOf("notify", "off")) {
            assertEquals(HostSettingsPatch().automaticUpdates("download"), HostSettings.Updates(mode).automaticPatch(true))
            assertNull(HostSettings.Updates(mode).automaticPatch(false))
        }
        assertNull(HostSettings.Updates("future").automaticPatch(true))
    }

    @Test
    fun channelsOnlyUseReportedValuesAndPatchOneSetting() {
        val old = decodeHostSettings(Json.parseToJsonElement("""{"updates":{"automatic":"off"}}""")).updates
        val stable = decodeHostSettings(Json.parseToJsonElement("""{"updates":{"channel":"stable"}}""")).updates
        val beta = stable.copy(channel = "beta")
        assertNull(listOf(old).channelSummary())
        assertEquals("stable", listOf(stable, old).channelSummary())
        assertEquals("mixed", listOf(stable, old, beta).channelSummary())
        assertNull(old.channelPatch("beta"))
        assertNull(stable.channelPatch("stable"))
        assertNull(stable.channelPatch("future"))
        assertEquals(Json.parseToJsonElement("""{"updates":{"channel":"beta"}}"""), stable.channelPatch("beta")?.json)
    }
}
