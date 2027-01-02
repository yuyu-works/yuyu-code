import Foundation
import Observation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct SessionBoardWorkTests {
  private func child(_ id: String, parent: String = "p", status: String = "running") throws -> SessionSummary {
    try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"\(id)","agentId":"a","projectPath":"/p","scratch":false,"status":"\(status)","attention":"none",
         "permissionCount":0,"createdAt":1,"updatedAt":2,"origin":"subagent","missing":false,"parentId":"\(parent)"}
        """.utf8))
  }

  private let task = BackgroundTask(id: "t", kind: "shell", title: "Build", status: .running, startedAt: 1)

  @Test func missingListOnEntryAndBoundedReadRetries() async throws {
    let failed = HostClient(channel: CallRecorder(errors: [
      "sessions.list": HostRequestError(code: "internal", message: "Try later")
    ]))
    var cache = HostCache()
    var recovery = BoardListRecovery()
    var screens = ScreenClaims()
    let screen = UUID()
    cache.load(sessions: [try child("a")], projects: [], agents: [], agentOptions: [])
    var gaps = await failed.lists(since: nil).gaps
    #expect(gaps[.sessions] == .whole)
    func next(reading: Bool = false) -> Duration? {
      recovery.nextRead(
        visible: !screens.sessionIds.isEmpty, missing: !cache.boardListReady || gaps[.sessions] != nil, busy: reading)
    }
    #expect(next() == nil)
    _ = screens.appear(screen, sessionId: "p")
    #expect(next() == .zero)
    #expect(next(reading: true) == nil)
    for ms in [500, 1000, 2000] {
      let token = cache.beginSessionsSync(supportsDelta: false)
      await #expect(throws: HostRequestError.self) { try await failed.sessionsSync(since: token.since) }
      cache.cancelSessionsSync(token)
      #expect(next() == .milliseconds(ms))
      #expect(next(reading: true) == nil)
    }
    #expect(next() == nil)
    _ = screens.disappear(screen, at: .now)
    #expect(next() == nil)
    _ = screens.appear(screen, sessionId: "p")
    #expect(next() == .zero)
    let restored = HostClient(channel: CallRecorder(["sessions.list": []]))
    let token = cache.beginSessionsSync(supportsDelta: false)
    cache.finishSessionsSync(token, sync: try await restored.sessionsSync(since: token.since))
    gaps[.sessions] = nil
    #expect(next() == nil)
    #expect(cache.boardListReady)
  }

  @Test func invalidatedListKeepsRequestingFullUntilComplete() throws {
    var cache = HostCache()
    cache.load(sessions: [try child("a")], projects: [], agents: [], agentOptions: [])
    cache.resetSessionsRevision()
    for full in [false, true] {
      let token = cache.beginSessionsSync(supportsDelta: true)
      #expect(token.since == 0)
      let delta = SessionListDelta(revision: 42, full: full, changed: [try child("a")], removed: [])
      let sync = SessionListSync(delta: delta, sessions: delta.changed, runState: true)
      let accepted = cache.finishSessionsSync(token, sync: sync)
      #expect(accepted)
      #expect(cache.boardListReady == full)
    }
    let next = cache.beginSessionsSync(supportsDelta: true)
    #expect(next.since == 42)
  }

  @Test func partialDeltaSurvivesResumeUntilFullListArrives() throws {
    var cache = HostCache()
    let initial = cache.beginSessionsSync(supportsDelta: true)
    let rows = [try child("a")]
    let full = SessionListDelta(revision: 7, full: true, changed: rows, removed: [])
    cache.finishSessionsSync(initial, sync: SessionListSync(delta: full, sessions: rows, runState: true))
    let incremental = cache.beginSessionsSync(supportsDelta: true)
    #expect(incremental.since == 7)
    let partial = try HostClient.decodeSessionListSync([
      "revision": 8, "full": false, "changed": [["id": "a"], try JSONValue(encoding: child("b"))], "removed": [],
    ])
    #expect(partial.failure?.stage == .decode)
    #expect(partial.sessions.map(\.id) == ["b"])
    cache.finishSessionsSync(incremental, sync: partial)
    cache.markSessionsNeedSync()
    #expect(cache.summaries["a"] != nil)
    #expect(!cache.boardListReady)
    let retry = cache.beginSessionsSync(supportsDelta: true)
    #expect(retry.since == 0)
    cache.cancelSessionsSync(retry)
    #expect(!cache.boardListReady)
    let current = cache.beginSessionsSync(supportsDelta: true)
    cache.finishSessionsSync(current, sync: SessionListSync(delta: full, sessions: rows, runState: true))
    #expect(cache.boardListReady)
  }

  @Test func unreadableDeltaForcesFullReadsAcrossResume() async throws {
    var cache = HostCache()
    let full: JSONValue = [
      "revision": 7, "full": true, "changed": [try JSONValue(encoding: child("a"))], "removed": [],
    ]
    let initial = cache.beginSessionsSync(supportsDelta: true)
    let good = HostClient(channel: CallRecorder(["sessions.list": full]))
    let baseline = try await good.sessionsSync(since: initial.since)
    cache.finishSessionsSync(initial, sync: baseline)
    #expect(cache.boardListReady)

    let ignored: [any Error] = [CancellationError(), HostRequestError(code: "offline", message: "Offline")]
    for error in ignored {
      let cancelled = cache.beginSessionsSync(supportsDelta: true)
      cache.cancelSessionsSync(cancelled, error: error)
      #expect(cache.boardListReady)
    }

    let broken: JSONValue = ["revision": 8, "full": false, "changed": [["id": "a"]], "removed": []]
    let channel = CallRecorder(["sessions.list": broken])
    let client = HostClient(channel: channel)
    let oldSuccess = cache.beginSessionsSync(supportsDelta: true)
    var lastFailure: (any Error)?
    for since in [7, 0] {
      let token = cache.beginSessionsSync(supportsDelta: true)
      do {
        _ = try await client.sessionsSync(since: token.since)
        Issue.record("An unreadable list must fail without replacing the cached rows")
        return
      } catch {
        #expect(ReplyFailure(error)?.stage == .decode)
        lastFailure = error
        let current = cache.cancelSessionsSync(token, error: error)
        #expect(current)
      }
      #expect(channel.last?.params["since"]?.intValue == since)
      #expect(!cache.boardListReady)
      cache.markSessionsNeedSync()
      let accepted = cache.finishSessionsSync(oldSuccess, sync: baseline)
      #expect(!accepted)
      #expect(!cache.boardListReady)
      #expect(cache.summaries["a"] != nil)
    }

    let oldFailure = cache.beginSessionsSync(supportsDelta: true)
    let current = cache.beginSessionsSync(supportsDelta: true)
    #expect(current.since == 0)
    let restored = try await good.sessionsSync(since: current.since)
    cache.finishSessionsSync(current, sync: restored)
    let accepted = cache.cancelSessionsSync(oldFailure, error: try #require(lastFailure))
    #expect(!accepted)
    #expect(cache.boardListReady)
    let next = cache.beginSessionsSync(supportsDelta: true)
    #expect(next.since == 7)
  }

  @Test func globalResyncWaitsForCurrentListEvenWhenSnapshotArrivesFirst() throws {
    var cache = HostCache()
    let list = SessionListSync(delta: nil, sessions: [try child("p", parent: "root"), try child("a")], runState: true)
    func board(_ id: String = "p", snapshotPending: Bool = false) -> SessionBoardWork {
      SessionBoardWork(
        id: id, summaries: cache.summaries,
        index: HomeTreeBuilder.build(summaries: cache.summaries, tasks: [:], projects: []).index,
        tasks: [task], connected: true, loaded: cache.boardListReady, awaitingSnapshot: snapshotPending)
    }
    let initial = cache.beginSessionsSync(supportsDelta: false)
    cache.finishSessionsSync(initial, sync: list)
    cache.markSessionsNeedSync()
    #expect(board().live)  // A clean resume can reuse the list.
    #expect(board(snapshotPending: true).status == .updating)
    #expect(board("other").live)  // A single thread gap is local to its session.

    let previous = cache.beginSessionsSync(supportsDelta: false)
    cache.markSessionsNeedSync(resetRevision: true)
    let current = cache.beginSessionsSync(supportsDelta: true)
    let snapshot: SessionView = try JSONValue.object([
      "id": "p", "agentId": "a", "projectPath": "/p", "status": "ready", "title": "P",
      "config": [], "commands": [], "createdAt": 1, "updatedAt": 3, "origin": "subagent",
      "queue": [], "queuePaused": false,
    ]).decode()
    let changed = cache.reconcileSummary(from: snapshot)
    #expect(changed)
    let accepted = cache.finishSessionsSync(previous, sync: list)
    #expect(!accepted)
    func expectPending() {
      let work = board()
      #expect(work.status == .updating)
      #expect(work.lastCount == 2)
      #expect(work.runningCount == 0)
      #expect(work.liveTask("t") == nil)
    }
    expectPending()
    cache.cancelSessionsSync(current)
    expectPending()
    let partial = cache.beginSessionsSync(supportsDelta: false)
    var incomplete = list
    incomplete.failure = ReplyFailure(stage: .decode, code: "missing")
    cache.finishSessionsSync(partial, sync: incomplete)
    expectPending()
    let retry = cache.beginSessionsSync(supportsDelta: false)
    cache.finishSessionsSync(retry, sync: SessionListSync(delta: nil, sessions: [], runState: true))
    #expect(board().live)
    #expect(board().runningCount == 1)
    #expect(board().liveTask("t") != nil)
  }

  @Test func reconnectWaitsForFreshBoard() {
    var recovery = HostConnectionRecovery()
    func work(cached: Bool = false) -> SessionBoardWork {
      SessionBoardWork(
        id: "p", summaries: [:], index: HomeTreeIndex(), tasks: [task],
        connected: recovery.displayedState == .connected,
        connecting: recovery.boardConnecting(signalBusy: recovery.displayedState == .reconnecting),
        listCached: cached)
    }
    recovery.channelStateChanged(.connected, resuming: false)
    recovery.channelStateChanged(.reconnecting, resuming: false)
    #expect(work().status == .connecting)
    // The channel's reconnecting timer can expire before the first dial finishes.
    recovery.channelStateChanged(.unreachable, resuming: false)
    #expect(work().status == .connecting)
    recovery.channelStateChanged(.connected, resuming: false)
    #expect(work(cached: true).status == .updating)
    #expect(work().status == .live)
    #expect(work().runningCount == 1)
  }

  @Test func foregroundRoundAndAutomaticRetries() {
    var recovery = HostConnectionRecovery()
    func work(busy: Bool = false, restarting: Bool = false, closing: ClosingReason? = nil) -> SessionBoardWork {
      SessionBoardWork(
        id: "p", summaries: [:], index: HomeTreeIndex(), tasks: [task], connected: false,
        connecting: recovery.boardConnecting(signalBusy: busy, restarting: restarting, closing: closing))
    }
    #expect(work(busy: true).status == .connecting)
    recovery.channelStateChanged(.hostOffline(since: nil), resuming: false)
    recovery.roundMissed()
    #expect(work().status == .lost)
    recovery.channelStateChanged(.unreachable, resuming: false)
    #expect(work().status == .lost)
    recovery.returnedToForeground()
    #expect(work().status == .connecting)
    #expect(work(closing: .stopping).status == .lost)
    recovery.roundMissed()
    #expect(work().status == .lost)
    #expect(work(busy: true).status == .lost)
    #expect(work(restarting: true, closing: .stopping).status == .connecting)
    for reason in ClosingReason.allCases where !reason.reconnects {
      #expect(work(busy: true, restarting: true, closing: reason).status == .lost)
    }
    recovery.roundMissed()
    #expect(work().status == .lost)
  }

  @Test func everyStaleInputBlocksLiveActions() {
    func work(
      loaded: Bool = true, listCached: Bool = false, listGap: Bool = false, sessionCached: Bool = false,
      retrying: Bool = false, matches: Bool = true, watched: Bool = true, needsRead: Bool = false,
      awaiting: Bool = false
    ) -> SessionBoardWork {
      SessionBoardWork(
        id: "p", summaries: [:], index: HomeTreeIndex(), tasks: [task], connected: true,
        loaded: loaded, listCached: listCached, listGap: listGap, sessionCached: sessionCached,
        retryingSnapshot: retrying, sessionMatches: matches, watched: watched, needsRead: needsRead,
        awaitingSnapshot: awaiting)
    }
    for board in [
      work(loaded: false), work(listCached: true), work(listGap: true), work(sessionCached: true),
      work(retrying: true), work(matches: false), work(watched: false), work(needsRead: true), work(awaiting: true),
    ] {
      #expect(board.status == .updating)
      #expect(board.lastCount == 1)
      #expect(board.runningCount == 0)
      #expect(board.liveTask("t") == nil)
    }
  }

  @Test func approvalsStayVisibleAsConnectionStatus() throws {
    let rows = try ["ask": child("ask", status: "awaiting_permission")]
    for connected in [false, true] {
      let work = SessionBoardWork(
        id: "p", summaries: rows, index: HomeTreeBuilder.build(summaries: rows, tasks: [:], projects: []).index,
        tasks: [], connected: connected)
      #expect(work.waitingAgents.count == 1)
      #expect(work.lastCount == 0 && work.runningCount == 0)
      #expect(work.hasHiddenRows == !connected)
    }
  }

  @Test func noWorkInAnyState() {
    for (connected, connecting, cached) in [
      (true, false, false), (true, false, true), (false, true, false), (false, false, false),
    ] {
      let work = SessionBoardWork(
        id: "p", summaries: [:], index: HomeTreeIndex(), tasks: [], connected: connected,
        connecting: connecting, listCached: cached)
      #expect(!work.hasWork)
    }
  }

  @Test func readsOnlyTheTrailingExitCode() {
    func code(_ summary: String?) -> Int? {
      var command = task
      command.status = .failed
      command.summary = summary
      return command.exitCode
    }
    #expect(code(#"Background command "x" failed with exit code 1"#) == 1)
    #expect(code(#"Background command "x" completed (exit code 0)"#) == 0)
    #expect(code("(exit code -1)") == -1)
    #expect(code("Failed with exit code 2.") == 2)
    #expect(code("Completed (exit code 0).") == 0)
    #expect(code(#"Background command "check exit code 3 handling" failed with exit code 1"#) == 1)
    #expect(code(#"Background command "explain exit code 3" was stopped"#) == nil)
    #expect(code("Check (exit code 3) was stopped") == nil)
    #expect(code("Command exited with code 1.") == 1)
    #expect(code("Command exited with code 0.") == 0)
    #expect(code("Command exited with code -1.") == -1)
    #expect(code("Command was terminated by signal or canceled.") == nil)
    #expect(code(#"Background command "echo exited with code 3" was stopped"#) == nil)
    #expect(code("Failed with exit code") == nil)
    #expect(code("") == nil)
    #expect(code(nil) == nil)
  }

  @Test func showsHostReasonOnlyForUnrecognizedFailures() {
    func reason(_ status: BackgroundTask.Status, _ summary: String?) -> String? {
      var command = task
      command.status = status
      command.summary = summary
      return command.hostFailureReason
    }

    let message = "The preview server could not start because the port is in use."
    #expect(reason(.failed, message) == message)
    #expect(reason(.failed, "Background command failed with exit code 1") == nil)
    #expect(reason(.failed, "Command exited with code 1.") == nil)
    #expect(reason(.failed, nil) == nil)
    #expect(reason(.failed, "") == nil)
    #expect(reason(.failed, "  \n") == nil)
    #expect(reason(.stopped, message) == nil)
    #expect(reason(.completed, message) == nil)
    #expect(reason(.running, message) == nil)
  }

  @Test func clearedHostReportOverridesStaleDescendants() throws {
    func work(_ fields: String, waiting: Bool = false) throws -> SessionBoardWork {
      let root = try JSONDecoder().decode(
        SessionSummary.self,
        from: Data(
          """
          {"id":"p","agentId":"a","projectPath":"/p","scratch":false,"status":"ready","attention":"none",
           "permissionCount":0,"createdAt":1,"updatedAt":2,"origin":"user","missing":false\(fields)}
          """.utf8))
      var rows = try ["p": root, "a": child("a"), "b": child("b", parent: "a", status: "starting")]
      if waiting { rows["ask"] = try child("ask", status: "awaiting_permission") }
      var stopped = task
      stopped.status = .stopped
      return SessionBoardWork(
        id: "p", summaries: rows, index: HomeTreeBuilder.build(summaries: rows, tasks: [:], projects: []).index,
        tasks: [stopped], connected: true)
    }
    #expect(try work("").agentCount == 2)
    let cleared = try work(#","stillRunning":null"#)
    #expect(!cleared.hasWork)
    #expect(cleared.runningAgents.isEmpty)
    #expect(try work(#","stillRunning":{"commands":1,"subagents":0}"#).agentCount == 0)
    let waiting = try work(#","stillRunning":{"subagents":1}"#, waiting: true)
    #expect(waiting.waitingAgents.map(\.id) == ["ask"])
    #expect(!waiting.hasWork)
  }

  @Test func detailFollowsLastUpdateAndRequiresFreshSnapshot() {
    func work(_ tasks: [BackgroundTask], live: Bool = true, awaiting: Bool = false) -> SessionBoardWork {
      SessionBoardWork(
        id: "p", summaries: [:], index: HomeTreeIndex(), tasks: tasks, connected: live, awaitingSnapshot: awaiting)
    }
    var stopped = task
    stopped.status = .stopped
    stopped.title = "Stopped build"
    let done = work([task, stopped])
    #expect(done.liveTask("t")?.status == .stopped)
    #expect(done.liveTask("t")?.title == done.finishedTasks.first?.title)
    #expect(work([task], live: false).liveTask("t") == nil)
    #expect(work([task], awaiting: true).liveTask("t") == nil)
    #expect(work([]).liveTask("t") == nil)
    #expect(work([stopped, task]).liveTask("t")?.status == .running)
  }

  @Test func currentThreadAndReconnect() throws {
    let a = try child("a")
    let p = try child("p", parent: "other", status: "ready")
    let summaries = ["p": p, "a": a]
    let index = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: []).index
    func work(_ id: String, _ tasks: [BackgroundTask], live: Bool = true) -> SessionBoardWork {
      SessionBoardWork(id: id, summaries: summaries, index: index, tasks: tasks, connected: live)
    }
    #expect(work("p", []).runningCount == 1)
    #expect(work("p", [task, task]).runningCount == 2)
    #expect(work("next", []).runningCount == 0)
    #expect(work("next", [task]).runningCount == 1)
    let cached = work("p", [task], live: false)
    #expect(cached.runningCount == 0)
    #expect(cached.lastCount == 2)
    #expect(work("p", [task]).runningCount == 2)
    let updated = ["p": p, "a": try child("a", status: "closed")]
    #expect(SessionBoardWork(id: "p", summaries: updated, index: index, tasks: [], connected: true).lastCount == 0)
    for status in [BackgroundTask.Status.completed, .failed, .stopped] {
      var end = task
      end.status = status
      #expect(work("p", [task, end]).runningCount == 1)
      #expect(work("next", [end]).runningCount == 0)
    }
  }

  @Test func traversesOnlyUnarchivedAgents() throws {
    var rows = try [
      child("a", status: "closed"), child("b", parent: "a", status: "starting"),
      child("p", parent: "b"), child("wait", status: "awaiting_permission"), child("ask"),
      child("old"), child("hidden", parent: "old"), child("user"), child("other", parent: "user"),
      child("failed", status: "failed"),
    ]
    rows[4].permissionCount = 1
    rows[5].archivedAt = 1
    rows[7].origin = .user
    let summaries = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
    let index = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: []).index
    let work = SessionBoardWork(id: "p", summaries: summaries, index: index, tasks: [], connected: true)
    #expect(work.runningAgents.map(\.id) == ["b"])
  }

  @Test func ignoresIdleServersButKeepsSchedulesAndMonitors() throws {
    let tasks = try JSONDecoder().decode(
      [BackgroundTask].self,
      from: Data(
        """
        [{"id":"d","kind":"shell","daemon":true,"title":"","status":"running","startedAt":1},
         {"id":"m","kind":"monitor","daemon":true,"title":"","status":"running","startedAt":1},
         {"id":"s","kind":"shell","schedule":{"mode":"timer"},"title":"","status":"running","startedAt":1}]
        """.utf8))
    let work = SessionBoardWork(
      id: "p", summaries: [:], index: HomeTreeIndex(), tasks: tasks + [task], connected: true, hasSwarm: true)
    #expect(Set(work.runningTasks.map(\.id)) == ["m", "s"])
    #expect(Set(work.boardTasks.map(\.id)) == ["d", "m", "s", "t"])
    #expect(
      SessionBoardWork(id: "p", summaries: [:], index: HomeTreeIndex(), tasks: tasks, connected: true).runningCount == 2
    )
  }

  @Test func mergesHostReportsWithoutCountingApprovals() throws {
    var root = try child("p", parent: "other", status: "ready")
    root.origin = .user
    let a = try child("a")
    let ask = try child("ask", status: "awaiting_permission")
    let wait = try child("wait", parent: "a", status: "awaiting_permission")
    let index = HomeTreeBuilder.build(
      summaries: ["p": root, "a": a, "ask": ask, "wait": wait], tasks: [:], projects: []
    ).index
    var timer = task
    timer.id = "timer"
    timer.schedule = .object(["mode": .string("timer")])
    func work(_ still: StillRunning?, live: Bool = true) -> SessionBoardWork {
      root.stillRunning = still
      return SessionBoardWork(
        id: "p", summaries: ["p": root, "a": a, "ask": ask, "wait": wait], index: index,
        tasks: [task, task, timer], connected: live)
    }
    let report = StillRunning(commands: 1, subagents: 4, monitors: 1, workflows: 1, scheduled: 2)
    #expect(work(report).runningCount == 7)
    #expect(work(report, live: false).lastCount == 7)
    #expect(work(report, live: false).runningCount == 0)
    #expect(work(StillRunning(subagents: 3)).runningCount == 3)
    #expect(work(nil).runningCount == 3)
  }

  @Test func summaryOnlyWorkAndUnknownCounts() throws {
    var root = try child("p", parent: "other", status: "ready")
    root.origin = .user
    func work(_ still: StillRunning?, id: String = "p") -> SessionBoardWork {
      root.stillRunning = still
      return SessionBoardWork(id: id, summaries: ["p": root], index: HomeTreeIndex(), tasks: [], connected: true)
    }
    let report = StillRunning(subagents: 3, scheduled: 2)
    #expect(work(report).taskCount == 2)
    #expect(work(report).agentCount == 3)
    #expect(work(report).boardTasks.isEmpty)
    #expect(work(report).runningAgents.isEmpty)
    #expect(!work(report, id: "other").hasWork)
    let unnamed = work(StillRunning(unnamed: true))
    #expect(unnamed.hasWork && unnamed.taskCount == 0)
    #expect(!work(StillRunning()).hasWork)
  }

  @Test func rewatchWaitsForTheReplacementSnapshot() {
    var claims = ScreenClaims(keptCount: 0)
    let screen = UUID()
    func work(needsRead: Bool = false, awaiting: Bool = false) -> SessionBoardWork {
      SessionBoardWork(
        id: "p", summaries: [:], index: HomeTreeIndex(), tasks: [task], connected: true,
        watched: claims.isWatched("p"), needsRead: needsRead, awaitingSnapshot: awaiting)
    }
    _ = claims.appear(screen, sessionId: "p")
    _ = claims.didWatch("p")
    #expect(work().runningCount == 1)
    _ = claims.disappear(screen, at: .now)
    _ = claims.appear(screen, sessionId: "p")
    #expect(work().runningCount == 0)
    #expect(work().lastCount == 1)
    _ = claims.didWatch("p")
    #expect(work(needsRead: true).status == .updating)
    #expect(work(awaiting: true).runningCount == 0)
    #expect(work().runningCount == 1)
  }

  @Test func swarmWorkDoesNotLoseUnrelatedAgentsToApprovals() throws {
    var root = try child("p", parent: "other", status: "ready")
    root.origin = .user
    root.stillRunning = StillRunning(subagents: 3, monitors: 1, scheduled: 1)
    let rows = try [
      "p": root, "ask": child("ask", status: "awaiting_permission"),
      "wait": child("wait", parent: "ask", status: "awaiting_permission"),
    ]
    var monitor = task
    monitor.kind = "monitor"
    monitor.schedule = .object(["mode": .string("timeout")])
    let work = SessionBoardWork(
      id: "p", summaries: rows, index: HomeTreeBuilder.build(summaries: rows, tasks: [:], projects: []).index,
      tasks: [monitor], connected: true, hasSwarm: true,
      swarmMembers: [
        SwarmMember(name: "lead", role: .coordinator, state: .working),
        SwarmMember(name: "ask", sessionId: "ask", state: .working),
        SwarmMember(name: "build", state: .working), SwarmMember(name: "verify", state: .working),
      ])
    #expect(work.agentCount == 2)
    #expect(work.taskCount == 2)
    #expect(work.runningCount == 4)
  }

  @Test func summaryClosureReadsOnlyOwnSubagentTree() throws {
    let root = try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"p","agentId":"a","projectPath":"/p","scratch":false,"status":"running","attention":"none",
         "permissionCount":0,"createdAt":1,"updatedAt":2,"origin":"user","missing":false}
        """.utf8))
    let c1 = try child("c1", parent: "p", status: "running")
    let g1 = try child("g1", parent: "c1", status: "running")
    let other = try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"other","agentId":"a","projectPath":"/p","scratch":false,"status":"running","attention":"none",
         "permissionCount":0,"createdAt":1,"updatedAt":2,"origin":"user","missing":false}
        """.utf8))
    let otherChild = try child("other-c", parent: "other", status: "running")
    let summaries = ["p": root, "c1": c1, "g1": g1, "other": other, "other-c": otherChild]
    let index = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: []).index

    var readIds: Set<String> = []
    let viaClosure = SessionBoardWork(
      id: "p",
      summary: { id in
        readIds.insert(id)
        return summaries[id]
      },
      index: index, tasks: [task], connected: true)
    let viaDict = SessionBoardWork(id: "p", summaries: summaries, index: index, tasks: [task], connected: true)

    #expect(readIds == ["p", "c1", "g1"])
    #expect(!readIds.contains("other"))
    #expect(!readIds.contains("other-c"))
    #expect(viaClosure.runningAgents.map(\.id) == viaDict.runningAgents.map(\.id))
    #expect(viaClosure.waitingAgents.map(\.id) == viaDict.waitingAgents.map(\.id))
    #expect(viaClosure.endedAgents.map(\.id) == viaDict.endedAgents.map(\.id))
    #expect(viaClosure.agentCount == viaDict.agentCount)
    #expect(viaClosure.taskCount == viaDict.taskCount)
    #expect(viaClosure.runningCount == viaDict.runningCount)
  }

  @Test func summaryClosureObservationIgnoresUnrelatedAndTracksSubtreeAndStructure() throws {
    let store = BoardWorkTestStore()
    let root = try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"p","agentId":"a","projectPath":"/p","scratch":false,"status":"running","attention":"none",
         "permissionCount":0,"createdAt":1,"updatedAt":10,"origin":"user","missing":false}
        """.utf8))
    var other = root
    other.id = "other"
    let c1 = try child("c1", parent: "p", status: "running")
    let g1 = try child("g1", parent: "c1", status: "running")
    store.set(root)
    store.set(other)
    store.set(c1)
    store.set(g1)

    func track(_ mutate: () -> Void) -> Int {
      let count = Mutex(0)
      withObservationTracking {
        _ = SessionBoardWork(
          id: "p", summary: { store.summary($0) }, index: store.index, tasks: [], connected: true)
      } onChange: {
        count.withLock { $0 += 1 }
      }
      mutate()
      return count.withLock { $0 }
    }

    // 100 updates to an unrelated session must never trigger invalidation.
    let unrelatedFires = track {
      for tick in 1...100 {
        var next = other
        next.updatedAt = Double(100 + tick)
        next.status = tick.isMultiple(of: 2) ? .ready : .running
        store.set(next)
      }
    }
    #expect(unrelatedFires == 0)

    // Own, child, and grandchild updates each trigger invalidation.
    #expect(track {
      var next = root
      next.updatedAt = 500
      store.set(next)
    } == 1)

    #expect(track {
      var next = c1
      next.updatedAt = 501
      store.set(next)
    } == 1)

    #expect(track {
      var next = g1
      next.updatedAt = 502
      store.set(next)
    } == 1)

    // Adding and removing a subagent trigger invalidation.
    let c2 = try child("c2", parent: "p", status: "running")
    #expect(track { store.set(c2) } == 1)
    #expect(track { store.remove("c2") } == 1)
  }
}

@Observable private final class BoardWorkTestSlot {
  var value: SessionSummary?
  init(_ value: SessionSummary? = nil) { self.value = value }
}

@Observable private final class BoardWorkTestStore {
  @ObservationIgnored private var slots: [String: BoardWorkTestSlot] = [:]
  private(set) var index = HomeTreeIndex()

  func slot(_ id: String) -> BoardWorkTestSlot {
    if let existing = slots[id] { return existing }
    let made = BoardWorkTestSlot()
    slots[id] = made
    return made
  }

  func summary(_ id: String) -> SessionSummary? { slot(id).value }

  func set(_ summary: SessionSummary) {
    let before = slot(summary.id).value
    slot(summary.id).value = summary
    if HomeTreeIndex.moves(before, summary) { rebuildIndex() }
  }

  func remove(_ id: String) {
    let before = slot(id).value
    slot(id).value = nil
    if HomeTreeIndex.moves(before, nil) { rebuildIndex() }
  }

  private func rebuildIndex() {
    var dict: [String: SessionSummary] = [:]
    for (k, v) in slots { if let s = v.value { dict[k] = s } }
    let next = HomeTreeBuilder.build(summaries: dict, tasks: [:], projects: []).index
    if index != next { index = next }
  }
}
