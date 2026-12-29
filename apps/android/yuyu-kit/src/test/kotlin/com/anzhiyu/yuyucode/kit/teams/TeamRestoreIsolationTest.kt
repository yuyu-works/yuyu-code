package com.anzhiyu.yuyucode.kit.teams

import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class TeamRestoreIsolationTest {
    @TempDir
    lateinit var folder: File

    @Test
    fun `a restore on the first team still lets the phone read and hand over keys in the next`() = runTest {
        val world = TeamWorld()
        val desk = Gear(Person("Owner"))
        val paused = world.team("Payments", desk)
        val active = world.team("Support", desk)
        val phone = WorldPhone(world, Person("Member"), folder)
        for (team in world.teams.values) {
            phone.identify(team)
            team.admit(phone.gear)
        }
        phone.app.refresh()
        val saved = phone.view(paused)

        val laptop = Gear(phone.person)
        for (team in world.teams.values) team.add(laptop, by = phone.gear, withKeys = false)
        world.instead = { path ->
            if (path.startsWith("/teams/${paused.id}/chain/from/")) TeamWorld.refusal(409, "restore_replay_mode") else null
        }
        phone.app.refresh()

        assertEquals(TeamReach.ANSWERED, phone.app.state.value.reach)
        assertEquals(saved.copy(isRestoring = true), phone.view(paused))
        assertFalse(phone.view(paused).canSign)
        assertTrue(paused.handedOver.isEmpty())
        assertTrue(phone.view(active).canSign)
        assertTrue(phone.view(active).devices.any { it.id == TeamIds.text(laptop.id) })
        assertTrue(active.handedOver.any { it.third == laptop.hex })

        world.instead = { null }
        phone.app.refresh()
        assertTrue(phone.view(paused).canSign)
        assertTrue(paused.handedOver.any { it.third == laptop.hex })
    }
}
