import Foundation
import Testing

@testable import YuyuKit

private func summary(
  _ id: String, parentId: String? = nil, task: String? = nil, origin: String = "user", title: String = "Title"
) throws -> SessionSummary {
  let json: JSONValue = [
    "id": .string(id), "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": .string(title),
    "status": "ready", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 2,
    "parentId": parentId.map(JSONValue.string) ?? nil, "origin": task == nil ? .string(origin) : "task",
    "description": nil,
    "missing": false, "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil, "archivedAt": nil,
    "task": task.map { ["taskId": .string($0), "stepId": "build", "roundId": "r1"] } ?? nil,
  ]
  return try json.decode()
}

private func listed(_ sessions: [SessionSummary]) -> HostCache {
  var cache = HostCache()
  cache.load(sessions: sessions, projects: [], agents: [], agentOptions: [])
  return cache
}

@Suite struct HostCacheChanges {
  @Test func namesTheSessionsEachChangeTouched() throws {
    var cache = listed([try summary("a"), try summary("b"), try summary("c")])
    let start = cache.summaryRevision
    #expect(cache.changedSessions(since: start) == [])

    cache.apply(.sessionSummary(try summary("a", title: "Renamed")))
    #expect(cache.changedSessions(since: start) == ["a"])
    cache.apply(.sessionRemoved(sessionId: "b"))
    cache.add(sessions: [try summary("d")])
    #expect(cache.changedSessions(since: start) == ["a", "b", "d"])

    // Events that change no summary leave the revision alone.
    let before = cache.summaryRevision
    cache.apply(.projectsChanged([]))
    #expect(cache.summaryRevision == before)
  }

  @Test func saysAnyMayHaveChangedAfterTheListIsReadAgain() throws {
    var cache = listed([try summary("a")])
    let start = cache.summaryRevision
    cache.apply(.sessionSummary(try summary("a", title: "Renamed")))
    cache.load(sessions: [try summary("a"), try summary("b")], projects: [], agents: [], agentOptions: [])
    #expect(cache.changedSessions(since: start) == nil)
    #expect(cache.changedSessions(since: cache.summaryRevision) == [])
  }

  @Test func saysAnyMayHaveChangedOnceItsRecordOfThemIsGone() throws {
    var cache = listed([try summary("a")])
    let start = cache.summaryRevision
    for index in 0..<40 { cache.apply(.sessionSummary(try summary("a", title: "Title \(index)"))) }
    #expect(cache.changedSessions(since: start) == nil)
    let recent = cache.summaryRevision - 1
    #expect(cache.changedSessions(since: recent) == ["a"])
  }

  @Test func namesWhatAnArchiveMovesAndTheStepsATaskTakesAlong() throws {
    var cache = listed([try summary("parent"), try summary("kid", parentId: "parent")])
    var start = cache.summaryRevision
    cache.archiveNow("parent", subSessions: false, at: 100)
    #expect(cache.changedSessions(since: start) == ["parent", "kid"])
    start = cache.summaryRevision
    cache.archiveSettled("parent", at: 100, archived: false)
    #expect(cache.changedSessions(since: start) == ["parent", "kid"])

    cache.add(sessions: [try summary("step", task: "t1")])
    start = cache.summaryRevision
    cache.apply(.taskRemoved(taskId: "t1"))
    #expect(cache.changedSessions(since: start) == ["step"])
    #expect(cache.summaries["step"] == nil)
  }

  @Test func keepsCountingWhenTheHostForgetsTheDevice() throws {
    var cache = listed([try summary("a")])
    let start = cache.summaryRevision
    cache.closed(.removed)
    #expect(cache.summaries.isEmpty)
    #expect(cache.summaryRevision > start)
    #expect(cache.changedSessions(since: start) == nil)
  }

  @Test func resetSessionsRevisionFreezesCursorUntilNextSync() throws {
    let runningA: SessionSummary = try JSONValue.object([
      "id": "a", "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": "A",
      "status": "running", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 2,
      "parentId": nil, "origin": "user", "description": nil, "missing": false, "branch": nil, "pr": nil,
      "model": nil, "pinnedAt": nil, "archivedAt": nil,
    ]).decode()
    let closedA: SessionSummary = try JSONValue.object([
      "id": "a", "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": "A",
      "status": "closed", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 3,
      "parentId": nil, "origin": "user", "description": nil, "missing": false, "branch": nil, "pr": nil,
      "model": nil, "pinnedAt": nil, "archivedAt": nil,
    ]).decode()
    let runningB: SessionSummary = try JSONValue.object([
      "id": "b", "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": "B",
      "status": "running", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 4,
      "parentId": nil, "origin": "user", "description": nil, "missing": false, "branch": nil, "pr": nil,
      "model": nil, "pinnedAt": nil, "archivedAt": nil,
    ]).decode()

    var cache = HostCache()
    cache.load(
      sessions: SessionListDelta(revision: 50, full: true, changed: [runningA], removed: []),
      projects: [], agents: [], agentOptions: []
    )
    #expect(cache.sessionsRevision == 50)
    #expect(cache.summaries["a"]?.working == true)

    // After a reset (for example global resync), a live event arriving before sessions.list
    // must update UI state without poisoning sessionsRevision to 53.
    cache.resetSessionsRevision()
    cache.apply(.sessionSummary(runningB, rev: 53))
    #expect(cache.summaries["b"]?.status == .running)
    #expect(cache.sessionsRevision == nil)

    // Once sessions.list completes, A turns idle and subsequent live events (including coalesced
    // revision jumps) advance sessionsRevision normally.
    cache.load(
      sessions: SessionListDelta(revision: 53, full: true, changed: [closedA, runningB], removed: []),
      projects: [], agents: [], agentOptions: []
    )
    #expect(cache.summaries["a"]?.status == .closed)
    #expect(cache.summaries["a"]?.working == false)
    #expect(cache.sessionsRevision == 53)

    cache.apply(.sessionSummary(runningB, rev: 55))
    #expect(cache.sessionsRevision == 55)
  }

  @Test func reconnectLiveEventBeforeSyncDoesNotSkipFinishedSessions() throws {
    func makeSummary(_ id: String, status: String, updatedAt: Double) throws -> SessionSummary {
      try JSONValue.object([
        "id": .string(id), "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": .string(id),
        "status": .string(status), "attention": "none", "permissionCount": 0, "createdAt": 1,
        "updatedAt": .double(updatedAt), "parentId": nil, "origin": "user", "description": nil, "missing": false,
        "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil, "archivedAt": nil,
      ]).decode()
    }

    var cache = HostCache()
    cache.load(
      sessions: SessionListDelta(
        revision: 50, full: true, changed: [try makeSummary("a", status: "running", updatedAt: 10)], removed: []
      ),
      projects: [], agents: [], agentOptions: []
    )
    #expect(cache.sessionsRevision == 50)
    #expect(cache.summaries["a"]?.working == true)

    // Connection drops; while offline, session A finishes (rev 51 -> ready, rev 52 -> closed).
    cache.markSessionsNeedSync()

    // On non-resumed reconnect, a live summary for active session B arrives with rev 53 BEFORE reload() calls sessions.list.
    cache.apply(.sessionSummary(try makeSummary("b", status: "running", updatedAt: 20), rev: 53))
    #expect(cache.summaries["b"]?.working == true)
    // Cursor must stay frozen at 50 until sessions.list completes.
    #expect(cache.sessionsRevision == 50)

    let token = cache.beginSessionsSync(supportsDelta: true)
    #expect(token.since == 50)

    let delta = SessionListDelta(
      revision: 53,
      full: false,
      changed: [
        try makeSummary("a", status: "closed", updatedAt: 15),
        try makeSummary("b", status: "running", updatedAt: 20),
      ],
      removed: []
    )
    let finished = cache.finishSessionsSync(
      token,
      sync: SessionListSync(delta: delta, sessions: delta.changed, runState: true)
    )
    #expect(finished)
    #expect(cache.summaries["a"]?.status == .closed)
    #expect(cache.summaries["a"]?.working == false)
    #expect(cache.sessionsRevision == 53)
    #expect(cache.needsSessionsBaselineSync == false)
  }

  @Test func concurrentSummaryFinishingDuringSessionsListIsNotClobberedBackToRunning() throws {
    func makeSummary(_ id: String, status: String, updatedAt: Double) throws -> SessionSummary {
      try JSONValue.object([
        "id": .string(id), "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": .string(id),
        "status": .string(status), "attention": "none", "permissionCount": 0, "createdAt": 1,
        "updatedAt": .double(updatedAt), "parentId": nil, "origin": "user", "description": nil, "missing": false,
        "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil, "archivedAt": nil,
      ]).decode()
    }

    var cache = HostCache()
    cache.load(
      sessions: SessionListDelta(
        revision: 50, full: true, changed: [try makeSummary("a", status: "running", updatedAt: 10)], removed: []
      ),
      projects: [], agents: [], agentOptions: []
    )

    // Begin reload sync; host snapshots delta at rev 60 while session A is still running.
    let token = cache.beginSessionsSync(supportsDelta: true)
    #expect(token.since == 50)

    // Before reload finishes awaiting all base lists, session A completes at rev 62 (after a coalesced rev 61).
    cache.apply(.sessionSummary(try makeSummary("a", status: "ready", updatedAt: 30), rev: 62))
    #expect(cache.summaries["a"]?.status == .ready)

    // Stale delta (rev 60, A still running) now completes. Replaying buffered rev 62 keeps A idle.
    let staleDelta = SessionListDelta(
      revision: 60,
      full: false,
      changed: [try makeSummary("a", status: "running", updatedAt: 25)],
      removed: []
    )
    let finished = cache.finishSessionsSync(
      token,
      sync: SessionListSync(delta: staleDelta, sessions: staleDelta.changed, runState: true)
    )
    #expect(finished)
    #expect(cache.summaries["a"]?.status == .ready)
    #expect(cache.summaries["a"]?.working == false)
    #expect(cache.sessionsRevision == 62)
  }

  @Test func onlyWhatTheHostWouldHaveListedIsTakenAsDeletedMeanwhile() throws {
    var cache = listed([
      try summary("kept"), try summary("deleted"), try summary("bot-work", origin: "bot_work"),
      try summary("routine-run", origin: "routine"), try summary("newer-kind", origin: "something_new"),
      try summary("step", task: "t1"),
    ])
    let token = cache.beginSessionsSync(supportsDelta: true, forceFull: true)
    // Created while the list was on its way, so that it is not on it either.
    cache.apply(.sessionSummary(try summary("created"), rev: 12))
    var before = cache.summaries
    let list = SessionListDelta(revision: 10, full: true, changed: [try summary("kept")], removed: [])
    let finished = cache.finishSessionsSync(
      token, sync: SessionListSync(delta: list, sessions: list.changed, runState: false))
    #expect(finished)
    #expect(cache.deletedSessions(since: before) == ["deleted", "bot-work"])

    // A task's steps are not on that list; they go with the task.
    before = cache.summaries
    cache.load(tasks: [])
    #expect(cache.deletedSessions(since: before) == ["step"])
  }

  @Test func reconcileSummaryFromOpenedSnapshotClearsStaleRunning() throws {
    let staleRunning: SessionSummary = try JSONValue.object([
      "id": "a", "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": "A",
      "status": "running", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 10,
      "turnStartedAt": 5, "parentId": nil, "origin": "user", "description": nil, "missing": false,
      "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil, "archivedAt": nil,
    ]).decode()
    let closedView: SessionView = try JSONValue.object([
      "id": "a", "agentId": "codex", "projectPath": "/tmp/project", "status": "closed", "title": "A",
      "config": [], "commands": [], "createdAt": 1, "updatedAt": 15, "origin": "user",
      "queue": [], "queuePaused": false,
    ]).decode()

    var cache = listed([staleRunning])
    #expect(cache.summaries["a"]?.working == true)
    let reconciled = cache.reconcileSummary(from: closedView)
    #expect(reconciled == true)
    #expect(cache.summaries["a"]?.status == .closed)
    #expect(cache.summaries["a"]?.working == false)
    #expect(cache.summaries["a"]?.turnStartedAt == nil)
  }
}
