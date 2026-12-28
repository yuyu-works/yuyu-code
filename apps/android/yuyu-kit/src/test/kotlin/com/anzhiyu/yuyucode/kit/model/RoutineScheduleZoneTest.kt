package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineScheduleZoneTest {
    private val phone = ZoneId.of("Asia/Singapore")
    private fun ms(value: String) = Instant.parse(value).toEpochMilli().toDouble()

    private fun list(schedule: String) = ModelJson.decodeFromString<RoutineList>(
        """{"timeZone":"UTC","routines":[{
            "id":"r","name":"Test","prompt":"Run","agentId":"codex",
            "trigger":{"kind":"schedule","schedule":$schedule}
        }]}""",
    )

    private fun RoutineChange.ScheduleChange.fields() =
        toJsonFields().getValue("trigger").jsonObject.getValue("schedule").jsonObject

    @Test
    fun dailyNineUsesHostTodayEvenWhenItIsAlreadyAfternoonOnPhone() {
        val response = list("""{"kind":"weekly","days":[0,1,2,3,4,5,6],"time":"09:00"}""")
        val trigger = response.routines.single().trigger
        val zone = trigger.scheduleZone(response.timeZone, phone)
        assertEquals(RoutineScheduleZone.Source.HOST, zone.source)
        val now = ms("2026-12-20T06:00:00Z")
        assertNull(trigger.schedule.problem(now, zone.id))
        assertEquals(
            (20..22).map { ms("2026-12-${it}T09:00:00Z") },
            trigger.schedule.nextThreeRuns(now, zone.id).map { it.at },
        )
        assertFalse("timeZone" in trigger.changeSchedule(Schedule.Once("2026-12-20T09:00")).fields())
    }

    @Test
    fun onceIsValidUntilHostNineIncludingFinalRecheck() {
        val response = list("""{"kind":"once","at":"2026-12-20T09:00"}""")
        val trigger = response.routines.single().trigger
        val zone = trigger.scheduleZone(response.timeZone, phone).id
        val now = ms("2026-12-20T06:00:00Z")
        val nine = ms("2026-12-20T09:00:00Z")
        assertEquals(ScheduleProblem.Reason.Past, trigger.schedule.problem(now, phone)?.reason)
        assertNull(trigger.schedule.problem(now, zone))
        assertEquals(nine, trigger.schedule.nextThreeRuns(now, zone).single().at)
        assertNull(trigger.schedule.problem(nine - 1, zone))
        assertEquals(ScheduleProblem.Reason.Past, trigger.schedule.problem(nine, zone)?.reason)
    }

    @Test
    fun explicitZoneSurvivesMinuteEditAndResolvesSpringGapOnHost() {
        val response = list("""{"kind":"weekly","days":[0],"time":"02:30","timeZone":"America/New_York"}""")
        val trigger = response.routines.single().trigger
        val change = trigger.changeSchedule((trigger.schedule as Schedule.Weekly).copy(time = "02:31"))
        assertEquals("America/New_York", change.fields().getValue("timeZone").jsonPrimitive.content)
        val saved = ModelJson.decodeFromJsonElement<RoutineTrigger>(change.toJsonFields().getValue("trigger"))
        assertEquals(Schedule.Weekly(listOf(0), "02:31", "America/New_York"), saved.schedule)
        val zone = saved.scheduleZone(response.timeZone, phone)
        assertEquals(RoutineScheduleZone.Source.TASK, zone.source)
        val runs = saved.schedule.nextThreeRuns(ms("2026-03-08T05:00:00Z"), zone.id)
        assertEquals(ScheduledRun(ms("2026-03-08T07:00:00Z"), ScheduledRun.Shift.GAP), runs.first())
        assertEquals(ms("2026-03-15T06:31:00Z"), runs[1].at)
        assertFalse("timeZone" in trigger.changeSchedule(Schedule.Every(15, runs.first().at)).fields())
    }

    @Test
    fun unavailableZonesFallBackWithoutSerializingThePhoneZone() {
        val trigger = RoutineTrigger(schedule = Schedule.STANDARD)
        assertEquals(phone, trigger.scheduleZone(null, phone).id)
        assertEquals(RoutineScheduleZone.Source.PHONE, trigger.scheduleZone("invalid", phone).source)
        val unknown = trigger.copy(timeZone = "Future/Zone")
        assertEquals(ZoneId.of("UTC"), unknown.scheduleZone("UTC", phone).id)
        assertEquals("Future/Zone", unknown.changeSchedule(Schedule.CronExpr("@daily")).timeZone)
    }
}
