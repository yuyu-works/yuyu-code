import Foundation
import Testing

@testable import YuyuKit

struct RoutineWaitTests {
  private func routine(_ extra: JSONObject, state: String = "on", run: JSONValue = .null) throws -> Routine {
    var object: JSONObject = [
      "id": "r", "name": "Once", "prompt": "p", "agentId": "claude-code", "projectPath": .null, "options": [],
      "trigger": ["kind": "schedule", "schedule": ["kind": "once", "at": "2026-01-01T09:00"]],
      "scope": ["level": "read", "web": false], "timeLimitMinutes": 60, "enabled": true, "createdAt": 0,
      "updatedAt": 0, "checkedThrough": 0, "state": .string(state), "nextRunAt": .null, "pause": .null,
      "activeRun": run, "lastRun": .null, "unseen": ["failed": 0, "ended": 0], "sessions": 0,
    ]
    object.merge(extra) { $1 }
    return try JSONValue.object(object).decode(as: Routine.self)
  }

  @Test(arguments: [
    ("plan_limit", Routine.Wait.planLimit), ("overlap", .overlap), ("bot_slots", .botSlots),
    ("bot_daily", .botDaily),
  ])
  func saysWhatAOneTimeRunWaitsFor(name: String, wait: Routine.Wait) throws {
    let routine = try routine(["waiting": ["for": .string(name), "at": 1]])
    #expect(routine.activity == .owed(wait, nil))
  }

  @Test func waitingForPlanLimitsIsNotShownAsPaused() throws {
    let pause: JSONValue = ["agentId": "claude-code", "window": "five_hour", "usedPercent": 92, "resetsAt": 5]
    let routine = try routine(["waiting": ["for": "plan_limit", "at": 1], "pause": pause], state: "paused")
    #expect(
      routine.activity
        == .owed(.planLimit, .init(agentId: "claude-code", window: "five_hour", usedPercent: 92, resetsAt: 5)))
  }

  @Test func itsRunComesFirst() throws {
    let run: JSONValue = [
      "id": "run", "routineId": "r", "trigger": "manual", "status": "queued",
    ]
    let routine = try routine(["waiting": ["for": "overlap", "at": 1]], run: run)
    #expect(routine.activity == .queued)
  }

  @Test func withoutTheFieldNothingChanges() throws {
    #expect(try routine([:]).activity == .on)
    #expect(try routine([:], state: "paused").activity == .paused(nil))
    #expect(try routine(["waiting": .null]).activity == .on)
  }

  @Test(arguments: [
    JSONValue.object(["for": "something_new", "at": 1]), .object([:]), .object(["for": 3]), .string("overlap"),
  ])
  func aValueItDoesNotKnowChangesNothingAndTheListStillReads(value: JSONValue) throws {
    let routine = try routine(["waiting": value], state: "paused")
    #expect(routine.activity == .paused(nil))
  }

  @Test func owedWaitStaysVisibleWhileARunIsWorking() throws {
    let run: JSONValue = [
      "id": "run", "routineId": "r", "trigger": "schedule", "status": "running", "startedAt": 100,
    ]
    let routine = try routine(["waiting": ["for": "overlap", "at": 1]], run: run)
    #expect(routine.owedWait?.wait == .overlap)
    #expect(routine.owedWait?.pause == nil)
    #expect(routine.activity == .running(since: 100))
  }

  @Test func owedWaitIgnoresDisabledAndUnknownAndCarriesPause() throws {
    let pause: JSONValue = ["agentId": "claude-code", "window": "five_hour", "usedPercent": 92, "resetsAt": 5]
    let plan = try routine(["waiting": ["for": "plan_limit", "at": 1], "pause": pause], state: "paused")
    #expect(plan.owedWait?.wait == .planLimit)
    #expect(
      plan.owedWait?.pause == .init(agentId: "claude-code", window: "five_hour", usedPercent: 92, resetsAt: 5))

    let disabled = try routine(["enabled": false, "waiting": ["for": "overlap", "at": 1]], state: "off")
    #expect(disabled.owedWait == nil)
    #expect(disabled.activity == .off)

    let unknown = try routine(["waiting": ["for": "something_new", "at": 1]])
    #expect(unknown.owedWait == nil)
  }
}
