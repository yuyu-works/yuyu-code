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

private func taskSummary(_ id: String, title: String = "Task") throws -> TaskSummary {
  let json: JSONValue = [
    "id": .string(id), "projectPath": "/tmp/project", "title": .string(title), "workflowId": "wf",
    "workflowName": "Workflow", "status": "running", "steps": [], "needsYou": false, "error": false,
    "running": true, "agents": [], "unread": false, "createdAt": 1, "updatedAt": 2,
  ]
  return try json.decode()
}

private func botRequest(_ id: String, botId: String, status: BotRequestStatus = .running) -> BotRequest {
  BotRequest(
    id: id, botId: botId, title: "Work",
    source: BotRequestSource(kind: .channel, channelKey: "plugin:gh:issues", channelShortLabel: "GH"),
    targetHostName: "Mac", projectPath: "/tmp/project", projectName: "project", sessionId: "s-\(id)", status: status)
}

private func reply(_ delta: SessionListDelta) -> HostListsReply {
  let away: any Error = CancellationError()
  return HostListsReply(
    sessions: .success(SessionListSync(delta: delta, sessions: delta.changed, runState: true)),
    projects: .failure(away), agents: .failure(away), agentOptions: .failure(away))
}

@Suite struct HostCacheChanges {
  @Test func partialListSurvivesResumeAndFailedRepair() throws {
    var cache = HostCache()
    var partial = SessionListSync(delta: nil, sessions: [try summary("a")], runState: true)
    partial.failure = ReplyFailure(stage: .decode, code: "missing")
    let token = cache.beginSessionsSync(supportsDelta: false)
    cache.finishSessionsSync(token, sync: partial)
    cache.markSessionsNeedSync()
    let repair = cache.beginSessionsSync(supportsDelta: true)
    cache.cancelSessionsSync(repair)
    #expect(cache.loaded && !cache.boardListReady)
    #expect(cache.summaries["a"] != nil)
    for full in [false, true] {
      let next = cache.beginSessionsSync(supportsDelta: true)
      #expect(next.since == 0)
      let delta = SessionListDelta(revision: 9, full: full, changed: [try summary("b")], removed: [])
      cache.finishSessionsSync(next, sync: SessionListSync(delta: delta, sessions: delta.changed, runState: true))
      #expect(cache.boardListReady == full)
    }
  }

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

  @Test(arguments: [PushNotice.Kind.turnEnded, .error], [true, false])
  func ordinaryAlertWaitsForConfirmedSessionDeletion(kind: PushNotice.Kind, online: Bool) throws {
    var session = try summary("s")
    session.attention = kind == .turnEnded ? .unread : .error
    var cache = listed([session])
    let inbox = AgentInboxReducerState()
    let notice = PushNotice(host: "signer", hostName: "Mac", tag: "s", kind: kind, sessionId: "s")
    var deleted: Set<String> = []
    func clears(_ alert: PushNotice) -> Bool {
      inbox.canClearNotification(
        alert, hostId: "mac", attention: cache.summaries["s"]?.attention, deletedSessions: deleted)
    }
    #expect(!clears(notice))
    if online {
      cache.apply(.sessionRemoved(sessionId: "s"))
      deleted.insert("s")
    } else {
      let before = cache.summaries
      let token = cache.beginSessionsSync(supportsDelta: true, forceFull: true)
      let list = SessionListDelta(revision: 10, full: true, changed: [], removed: [])
      let finished = cache.finishSessionsSync(
        token, sync: SessionListSync(delta: list, sessions: [], runState: false))
      #expect(finished)
      #expect(!clears(notice))
      deleted = cache.deletedSessions(since: before)
    }
    #expect(clears(notice))
    #expect(!inbox.canClearNotification(notice, hostId: "other"))
    #expect(!clears(notice.unanswered(typed: "Draft")))
    var numbered = notice
    numbered.inboxItemId = "one"
    #expect(!clears(numbered))
    var routine = notice
    routine.kind = .routineEnded
    #expect(!clears(routine))
    cache.apply(.sessionSummary(session))
    #expect(!clears(notice))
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

  @Test func updatesPinnedProjectOrderOptimisticallyWhilePreservingOtherNoProjectFields() {
    var cache = HostCache()
    cache.load(
      noProject: NoProject(
        pinnedAt: 100, sessionSort: .custom, sessionOrder: ["s1"], pinnedSessionSort: .pin,
        pinnedProjectOrder: ["/a", "/b"]))
    #expect(cache.setPinnedProjectOrder(["/b", "/a"]) == true)
    #expect(cache.noProject?.pinnedProjectOrder == ["/b", "/a"])
    #expect(cache.noProject?.pinnedAt == 100)
    #expect(cache.noProject?.sessionSort == .custom)
    #expect(cache.noProject?.sessionOrder == ["s1"])
    #expect(cache.setPinnedProjectOrder(["/b", "/a"]) == false)
  }

  @Test func replaysEventsFromBeforeAndDuringTheReloadTask() throws {
    var cache = listed([try summary("a"), try summary("b")])
    cache.apply(delta: SessionListDelta(revision: 10, full: false, changed: [], removed: []))
    cache.sessionsAsked()
    cache.apply(.sessionSummary(try summary("a", title: "Early"), rev: 12))
    let token = cache.beginSessionsSync(supportsDelta: true)
    #expect(token.since == 10)
    cache.apply(.sessionRemoved(sessionId: "b", rev: 13))
    #expect(cache.sessionsRevision == 10)
    let delta = SessionListDelta(
      revision: 11, full: true, changed: [try summary("a"), try summary("b")], removed: [])
    let applied = cache.finishSessionsSync(
      token, sync: SessionListSync(delta: delta, sessions: delta.changed, runState: true))
    #expect(applied)
    #expect(cache.summaries["a"]?.title == "Early")
    #expect(cache.summaries["b"] == nil)
    #expect(cache.sessionsRevision == 13)
  }

  @Test func keepsWhatCameWhileTheSessionsWereRead() throws {
    for full in [true, false] {
      var cache = listed([try summary("a"), try summary("b"), try summary("c")])
      cache.apply(delta: SessionListDelta(revision: 10, full: false, changed: [], removed: []))

      cache.sessionsAsked()
      cache.apply(.sessionSummary(try summary("a", title: "Before the answer"), rev: 11))
      cache.apply(.sessionSummary(try summary("b", title: "After the answer"), rev: 13))
      cache.apply(.sessionRemoved(sessionId: "c", rev: 14))
      cache.apply(.sessionSummary(try summary("new", title: "Started"), rev: 15))
      let answered = [
        try summary("a", title: "As answered"), try summary("b", title: "As answered"), try summary("c"),
      ]
      cache.load(reply(SessionListDelta(revision: 12, full: full, changed: answered, removed: [])))

      #expect(cache.summaries["a"]?.title == "As answered")
      #expect(cache.summaries["b"]?.title == "After the answer")
      #expect(cache.summaries["c"] == nil)
      #expect(cache.summaries["new"]?.title == "Started")
      #expect(cache.sessionsRevision == 15)
    }
  }

  /// A connection that ends before the list is in leaves what changed while it was gone to the next.
  @Test func asksAgainForWhatNoListBrought() throws {
    var cache = listed([try summary("a"), try summary("b")])
    cache.apply(delta: SessionListDelta(revision: 10, full: false, changed: [], removed: []))
    cache.apply(.sessionSummary(try summary("a"), rev: 11))
    #expect(cache.sessionsRevision == 11)

    // `b` changed at 12 while the phone was away.
    cache.sessionsAsked()
    cache.apply(.sessionSummary(try summary("a", title: "Live"), rev: 13))
    #expect(cache.summaries["a"]?.title == "Live")
    #expect(cache.sessionsRevision == 11)

    cache.sessionsAsked()
    #expect(cache.sessionsRevision == 11)
    let missed = [try summary("a", title: "Live"), try summary("b", title: "While away")]
    cache.load(reply(SessionListDelta(revision: 13, full: false, changed: missed, removed: [])))
    #expect(cache.summaries["b"]?.title == "While away")
    cache.apply(.sessionSummary(try summary("a"), rev: 14))
    #expect(cache.sessionsRevision == 14)
  }

  /// Task events arriving while `tasks.list` waits on other reload requests survive the older list.
  @Test func keepsTaskChangesThatArrivedWhileTasksWereRead() throws {
    var cache = HostCache()
    cache.load(tasks: [try taskSummary("t1", title: "Old"), try taskSummary("t2", title: "Gone")])
    cache.add(sessions: [try summary("step-t2", task: "t2")])

    cache.listAsked(.tasks)
    cache.apply(.taskChanged(try taskSummary("t1", title: "Middle")))
    cache.apply(.taskChanged(try taskSummary("t1", title: "Updated")))
    cache.apply(.taskChanged(try taskSummary("t2", title: "Before delete")))
    cache.apply(.taskRemoved(taskId: "t2"))
    cache.apply(.taskChanged(try taskSummary("t3", title: "Started")))

    let items = try HostItems<TaskSummary>(
      try JSONValue(encoding: [try taskSummary("t1", title: "Old"), try taskSummary("t2", title: "Gone")]), id: "id")
    cache.load(tasks: items)

    #expect(cache.tasks["t1"]?.title == "Updated")
    #expect(cache.tasks["t2"] == nil)
    #expect(cache.summaries["step-t2"] == nil)
    #expect(cache.tasks["t3"]?.title == "Started")

    // Once answered, a later list is not overwritten by the earlier round's events.
    cache.load(tasks: [try taskSummary("t1", title: "Later")])
    #expect(cache.tasks["t1"]?.title == "Later")
    #expect(cache.tasks["t3"] == nil)
  }

  @Test(arguments: [BotRequestStatus.cancelled, .delivered, .queued])
  func keepsBotRequestAnswerThroughFiveOldPushes(_ status: BotRequestStatus) {
    var cache = HostCache()
    var old = botRequest("req", botId: "bot", status: status == .delivered ? .delivered : .waitingHost)
    old.updatedAt = 10
    var answer = old
    answer.status = status
    answer.updatedAt = 20
    if status == .delivered { answer.archivedAt = 20 }

    cache.listAsked(.bots)
    cache.apply(.botRequest(answer))
    for _ in 1...5 {
      old.updatedAt += 1
      cache.apply(.botRequest(old))
      #expect(cache.botRequests[old.id] == answer)
    }
    cache.load(bots: BotList(bots: [], requests: [old]))
    #expect(cache.botRequests[old.id] == answer)

    var next = old
    next.updatedAt = answer.updatedAt
    cache.apply(.botRequest(next))
    #expect(cache.botRequests[old.id] == next)
    next.updatedAt += 1
    next.status = .running
    cache.apply(.botRequest(next))
    #expect(cache.botRequests[old.id] == next)

    // After a clock reset, a fresh list must replace the previous baseline.
    cache.listAsked(.bots)
    cache.apply(.botRequest(answer))
    cache.load(bots: BotList(bots: [], requests: [old]))
    #expect(cache.botRequests[old.id] == old)
  }

  /// Bot and request events arriving while `bots.list` waits survive the older list.
  @Test func keepsBotAndRequestChangesThatArrivedWhileBotsWereRead() throws {
    var cache = HostCache()
    let oldB1 = BotView(id: "b1", name: "Old B1", handle: "b1")
    let oldB2 = BotView(id: "b2", name: "Old B2", handle: "b2")
    let oldReq1 = botRequest("r1", botId: "b1", status: .running)
    let oldReq2 = botRequest("r2", botId: "b2", status: .running)
    cache.load(bots: BotList(bots: [oldB1, oldB2], requests: [oldReq1, oldReq2]))

    cache.listAsked(.bots)
    cache.apply(.botChanged(BotView(id: "b1", name: "Middle B1", handle: "b1")))
    cache.apply(.botChanged(BotView(id: "b1", name: "Renamed B1", handle: "b1")))
    cache.apply(.botRequest(botRequest("r1", botId: "b1", status: .delivered)))
    cache.apply(.botRequest(botRequest("r3", botId: "b1", status: .waitingUser)))
    cache.apply(.botRequest(botRequest("r4", botId: "b2", status: .waitingUser)))
    cache.apply(.botRemoved(botId: "b2"))
    cache.apply(.botChanged(BotView(id: "b3", name: "New B3", handle: "b3")))
    let liveChannel = BotChannelView(
      channelKey: "plugin:tg:bot", pluginId: "tg", pluginTitle: "Telegram", channelId: "bot",
      title: ["en": "Telegram"], shortLabel: "TG", state: .connected, detail: "@dev_bot")
    cache.apply(.botChannelsChanged([liveChannel]))

    cache.load(bots: BotList(bots: [oldB1, oldB2], requests: [oldReq1, oldReq2], channels: []))

    #expect(cache.bots["b1"]?.name == "Renamed B1")
    #expect(cache.bots["b2"] == nil)
    #expect(cache.bots["b3"]?.name == "New B3")
    #expect(cache.botRequests["r1"]?.status == .delivered)
    #expect(cache.botRequests["r2"] == nil)
    #expect(cache.botRequests["r3"]?.status == .waitingUser)
    #expect(cache.botRequests["r4"] == nil)
    #expect(cache.botChannels == [liveChannel])

    // Once answered, a later list is not overwritten by the earlier round's events.
    cache.load(bots: BotList(bots: [BotView(id: "b1", name: "Later B1", handle: "b1")], requests: []))
    #expect(cache.bots["b1"]?.name == "Later B1")
    #expect(cache.bots["b3"] == nil)
    #expect(cache.botRequests.isEmpty)
  }

  @Test func welcomeDiscardsOldBotEventsBeforeTheNewListAndLateReply() throws {
    let key = "plugin:tg:bot"
    let group = BotChat(id: "g", kind: .channel, channel: BotChatChannel(channelKey: key, chatId: "g"))
    let current = BotView(
      id: "b", name: "Dev", handle: "dev",
      channels: [key: .init(enabled: true, maxLevel: .full, access: ["owner": "act"])], chats: [group])
    var old = current
    old.channels?[key]?.access = ["owner": "ask"]
    var cache = HostCache()
    let previous = cache.listAsked(.bots, reset: false)
    cache.apply(.botChanged(old))
    #expect(old.chatCeiling(for: group) == .read)

    // A quiet welcome starts a new read while the previous one is still waiting.
    cache.botListWelcome()
    let next = cache.listAsked(.bots, reset: false)
    cache.load(bots: BotList(bots: [current], requests: []))
    #expect(cache.bots["b"]?.chatCeiling(for: group) == .full)
    #expect(previous != next)
    // HostModel rejects the late list and only releases its old token.
    if cache.isPendingList(.bots, epoch: previous) {
      cache.load(bots: BotList(bots: [old], requests: []))
    } else {
      cache.listFailed(.bots, epoch: previous)
    }
    let shown = try #require(cache.bots["b"])
    #expect(shown.effectiveChatLevel(for: shown.chat(id: group.id)) == current.effectiveChatLevel(for: group))

    // Reads within one welcome must still share changes made after the first request.
    let first = cache.listAsked(.bots, reset: false)
    cache.apply(.botChanged(old))
    let joined = cache.listAsked(.bots, reset: false)
    #expect(first == joined)
    cache.listFailed(.bots, epoch: previous)
    for _ in 0..<2 {
      cache.load(bots: BotList(bots: [current], requests: []))
      #expect(cache.bots["b"]?.effectiveChatLevel(for: group) == .read)
    }
    #expect(!cache.isPendingList(.bots, epoch: joined))
  }

  /// Overlapping `bots.list` reads (e.g. `readLists` + `refreshBots`) keep the buffer until every
  /// in-flight read finishes, so a removal after the first answer is not undone by the older second.
  @Test func overlappingBotReadsKeepRemovalsUntilAllInFlightReadsFinish() {
    var cache = HostCache()
    let oldB1 = BotView(id: "b1", name: "Old B1", handle: "b1")
    let oldB2 = BotView(id: "b2", name: "Old B2", handle: "b2")
    let oldReq2 = botRequest("r2", botId: "b2", status: .running)
    cache.load(bots: BotList(bots: [oldB1, oldB2], requests: [oldReq2]))

    // Reconnect reload starts, then refreshBots joins without clearing the buffer.
    _ = cache.listAsked(.bots, reset: true)
    cache.apply(.botChanged(BotView(id: "b1", name: "Renamed B1", handle: "b1")))
    let refreshEpoch = cache.listAsked(.bots, reset: false)

    // First response (`refreshBots`) arrives, then `b2` is removed while `readLists` is still in flight.
    cache.load(bots: BotList(bots: [BotView(id: "b1", name: "Renamed B1", handle: "b1"), oldB2], requests: [oldReq2]))
    cache.apply(.botRemoved(botId: "b2"))
    #expect(cache.bots["b2"] == nil)

    // Second, older response (`readLists`) arrives containing `oldB1` and `oldB2`: `b2` stays removed.
    cache.load(bots: BotList(bots: [oldB1, oldB2], requests: [oldReq2]))
    #expect(cache.bots["b1"]?.name == "Renamed B1")
    #expect(cache.bots["b2"] == nil)
    #expect(cache.botRequests["r2"] == nil)

    // After both reads finish, the buffer is gone and a subsequent read is applied cleanly.
    cache.load(bots: BotList(bots: [BotView(id: "b1", name: "Fresh B1", handle: "b1")], requests: []))
    #expect(cache.bots["b1"]?.name == "Fresh B1")

    // A failed read decrements in-flight count and ignores stale epochs after a reconnect reset.
    let failedEpoch = cache.listAsked(.bots, reset: true)
    let joinedEpoch = cache.listAsked(.bots, reset: false)
    #expect(joinedEpoch == failedEpoch)
    cache.apply(.botRemoved(botId: "b1"))
    cache.listFailed(.bots, epoch: joinedEpoch)
    // One read still in flight, so removal is still replayed when it answers.
    cache.load(bots: BotList(bots: [oldB1], requests: []))
    #expect(cache.bots["b1"] == nil)

    // A stale failure from an earlier epoch must not clear a newer reconnect read.
    let newEpoch = cache.listAsked(.bots, reset: true)
    cache.apply(.botRemoved(botId: "b2"))
    cache.listFailed(.bots, epoch: refreshEpoch)
    #expect(newEpoch != refreshEpoch)
    #expect(!cache.isPendingList(.bots, epoch: refreshEpoch))
    #expect(cache.isPendingList(.bots, epoch: newEpoch))
    cache.load(bots: BotList(bots: [oldB2], requests: []))
    #expect(cache.bots["b2"] == nil)
  }
}
