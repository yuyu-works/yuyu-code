import Foundation
import Testing

@testable import YuyuKit

// MARK: - #1023 HostSessionModelCache tests

private final class DummyHost {
  let id: String
  init(id: String) { self.id = id }
}

private final class DummySwarmModel {
  let hostId: String
  let sessionId: String
  weak var host: DummyHost?
  var active = false
  var stopped = false

  init(host: DummyHost, sessionId: String) {
    self.hostId = host.id
    self.host = host
    self.sessionId = sessionId
  }

  func stop() {
    stopped = true
  }
}

@Suite struct SwarmSessionCacheTests {
  @Test func reusesInstanceAndReleasesHostAfterRemoveHost() {
    var cache = HostSessionModelCache<DummyHost, DummySwarmModel>(maxEntries: 8)
    weak var weakHost: DummyHost?
    var evicted: [DummySwarmModel] = []

    do {
      let host = DummyHost(id: "host-a")
      weakHost = host
      let first = cache.getOrCreate(
        host: host, hostId: host.id, sessionId: "sess-1",
        onEvict: {
          $0.stop()
          evicted.append($0)
        },
        make: { DummySwarmModel(host: host, sessionId: "sess-1") })
      let second = cache.getOrCreate(
        host: host, hostId: host.id, sessionId: "sess-1",
        make: { DummySwarmModel(host: host, sessionId: "sess-1") })
      #expect(first === second)
      #expect(cache.cached(host: host, hostId: host.id, sessionId: "sess-1") === first)
      #expect(cache.cached(hostId: host.id, sessionId: "sess-1") === first)

      cache.removeHost(host.id) {
        $0.stop()
        evicted.append($0)
      }
      #expect(cache.cached(host: host, hostId: host.id, sessionId: "sess-1") == nil)
      #expect(cache.cached(hostId: host.id, sessionId: "sess-1") == nil)
      #expect(cache.isEmpty)
      #expect(evicted.count == 1)
      #expect(evicted[0].stopped)
    }

    #expect(weakHost == nil)
  }

  @Test func doesNotStronglyRetainHostEvenWithoutExplicitRemoval() {
    var cache = HostSessionModelCache<DummyHost, DummySwarmModel>(maxEntries: 8)
    weak var weakHost: DummyHost?
    var evictedCount = 0

    do {
      let host = DummyHost(id: "host-ephemeral")
      weakHost = host
      _ = cache.getOrCreate(
        host: host, hostId: host.id, sessionId: "sess-1",
        make: { DummySwarmModel(host: host, sessionId: "sess-1") })
    }

    // Host must deallocate immediately when callers drop it.
    #expect(weakHost == nil)
    let lookup = cache.cached(hostId: "host-ephemeral", sessionId: "sess-1") {
      $0.stop()
      evictedCount += 1
    }
    #expect(lookup == nil)
    #expect(evictedCount == 1)
    #expect(cache.isEmpty)
  }

  @Test func replacesStaleHostInstanceSharingSameHostId() {
    var cache = HostSessionModelCache<DummyHost, DummySwarmModel>(maxEntries: 8)
    let oldHost = DummyHost(id: "host-repaired")
    let newHost = DummyHost(id: "host-repaired")
    var stoppedOld = false

    let oldModel = cache.getOrCreate(
      host: oldHost, hostId: oldHost.id, sessionId: "sess-1",
      make: { DummySwarmModel(host: oldHost, sessionId: "sess-1") })
    #expect(cache.cached(host: newHost, hostId: newHost.id, sessionId: "sess-1") == nil)

    let newModel = cache.getOrCreate(
      host: newHost, hostId: newHost.id, sessionId: "sess-1",
      onEvict: {
        $0.stop()
        if $0 === oldModel { stoppedOld = true }
      },
      make: { DummySwarmModel(host: newHost, sessionId: "sess-1") })
    #expect(newModel !== oldModel)
    #expect(stoppedOld)
    #expect(cache.cached(host: newHost, hostId: newHost.id, sessionId: "sess-1") === newModel)
  }

  @Test func boundsCacheWithLRUEvictionAndPreservesActiveModelsOnTrimMemory() {
    var cache = HostSessionModelCache<DummyHost, DummySwarmModel>(maxEntries: 2)
    let host = DummyHost(id: "host-lru")

    let m1 = cache.getOrCreate(
      host: host, hostId: host.id, sessionId: "s1", isActive: { $0.active },
      make: { DummySwarmModel(host: host, sessionId: "s1") })
    m1.active = true

    let m2 = cache.getOrCreate(
      host: host, hostId: host.id, sessionId: "s2", isActive: { $0.active },
      make: { DummySwarmModel(host: host, sessionId: "s2") })
    let m3 = cache.getOrCreate(
      host: host, hostId: host.id, sessionId: "s3", isActive: { $0.active },
      onEvict: { $0.stop() },
      make: { DummySwarmModel(host: host, sessionId: "s3") })

    // s1 is active so s2 (oldest inactive) must be evicted when s3 pushes count past maxEntries.
    #expect(cache.count == 2)
    #expect(m2.stopped)
    #expect(!m1.stopped)
    #expect(!m3.stopped)
    #expect(cache.cached(host: host, hostId: host.id, sessionId: "s1") === m1)
    #expect(cache.cached(host: host, hostId: host.id, sessionId: "s2") == nil)
    #expect(cache.cached(host: host, hostId: host.id, sessionId: "s3") === m3)

    // trimMemory drops idle s3 while keeping active s1.
    cache.trimMemory(isActive: { $0.active }, onEvict: { $0.stop() })
    #expect(m3.stopped)
    #expect(!m1.stopped)
    #expect(cache.count == 1)
    #expect(cache.cached(host: host, hostId: host.id, sessionId: "s1") === m1)
  }
}

// MARK: - #1123 Pending approvals cache & optimistic answer tests

@Suite struct SwarmApprovalRequestStateTests {
  private func makeToolEntry(id: String) -> ThreadEntry {
    ThreadEntry(json: [
      "kind": "tool",
      "id": .string(id),
      "title": "Run command",
      "status": "pending",
      "content": [],
      "locations": [],
      "permission": [
        "requestId": .string("req-\(id)"),
        "options": [
          ["id": "allow", "name": "Approve", "kind": "allow_once"],
          ["id": "reject", "name": "Reject", "kind": "reject_once"],
        ],
      ],
    ])
  }

  @Test func failedFetchIsNotCachedAndRetriesCleanlyOnSameSignature() {
    var state = SwarmApprovalRequestState()
    let sig = "swarm:1:1000:0"

    let token1 = state.beginFetch(sessionId: "worker-1", signature: sig)
    #expect(token1 != nil)
    // Duplicate non-forced fetch while in flight is deduplicated.
    #expect(!state.shouldFetch(sessionId: "worker-1", signature: sig))

    // Transient failure must not populate an empty bucket.
    state.recordFailure(sessionId: "worker-1", token: token1!)
    #expect(state.bucket(for: "worker-1") == nil)
    #expect(state.shouldFetch(sessionId: "worker-1", signature: sig))

    // Retry with the exact same signature succeeds and caches the entries.
    let token2 = state.beginFetch(sessionId: "worker-1", signature: sig)
    #expect(token2 != nil)
    let entry = makeToolEntry(id: "tool-1")
    let committed = state.recordSuccess(
      sessionId: "worker-1", signature: sig, token: token2!, entries: [entry], askedAt: ["tool-1": 1000])
    #expect(committed)
    #expect(state.bucket(for: "worker-1")?.entries.count == 1)
    #expect(!state.shouldFetch(sessionId: "worker-1", signature: sig))
    // Forced refresh (e.g. pull-to-refresh) still fetches even with matching signature.
    #expect(state.shouldFetch(sessionId: "worker-1", signature: sig, force: true))
  }

  @Test func staleInFlightTokenCannotOverwriteNewerFetchOrCommitAfterPrune() {
    var state = SwarmApprovalRequestState()
    let sig1 = "swarm:1:1000:0"
    let sig2 = "swarm:1:1000:1"

    let oldToken = state.beginFetch(sessionId: "worker-1", signature: sig1)!
    let newToken = state.beginFetch(sessionId: "worker-1", signature: sig2, force: true)!

    // Older in-flight response settles after a newer forced fetch started: must be ignored.
    let oldCommitted = state.recordSuccess(
      sessionId: "worker-1", signature: sig1, token: oldToken, entries: [], askedAt: [:])
    #expect(!oldCommitted)
    #expect(state.bucket(for: "worker-1") == nil)

    // Failure of the old token must not clear the newer in-flight token either.
    state.recordFailure(sessionId: "worker-1", token: oldToken)
    let entry = makeToolEntry(id: "tool-2")
    let newCommitted = state.recordSuccess(
      sessionId: "worker-1", signature: sig2, token: newToken, entries: [entry], askedAt: [:])
    #expect(newCommitted)
    #expect(state.bucket(for: "worker-1")?.entries.map(\.id) == ["tool-2"])

    // Pruning a session that is no longer waiting invalidates any in-flight token for it.
    let token3 = state.beginFetch(sessionId: "worker-1", signature: "swarm:1:2000:1")!
    #expect(state.needsPrune(waitingSessionIds: []))
    state.prune(waitingSessionIds: [])
    let committedAfterPrune = state.recordSuccess(
      sessionId: "worker-1", signature: "swarm:1:2000:1", token: token3, entries: [], askedAt: [:])
    #expect(!committedAfterPrune)
  }

  @Test func answeredThreadDoesNotHideANewMemberRequest() throws {
    var state = SwarmApprovalRequestState()
    let old = makeToolEntry(id: "answered")
    let next = makeToolEntry(id: "next")
    let sid = "worker"
    let started = state.beginFetch(sessionId: sid, signature: "new")
    let token = try #require(started)
    state.recordSuccess(sessionId: sid, signature: "new", token: token, entries: [next], askedAt: [:])
    #expect(state.waitingEntries(sessionId: sid, thread: [old]).map(\.id) == [old.id])
    state.markOptimisticallyAnswered(SwarmApprovalKey(sessionId: sid, entryId: old.id))
    #expect(state.waitingEntries(sessionId: sid, thread: [old]).map(\.id) == [next.id])
    state.markOptimisticallyAnswered(SwarmApprovalKey(sessionId: sid, entryId: next.id))
    #expect(state.waitingEntries(sessionId: sid, thread: [old]).isEmpty)
    #expect(!state.shouldSynthesizePendingPlaceholder(sessionId: sid, addedCount: 0, skippedOptimistic: false))
  }

  @Test func optimisticAnswerSuppressesPhantomPendingBeforeAndAfterEmptyRefresh() {
    var state = SwarmApprovalRequestState()
    let sid = "host:worker-1"
    let key = SwarmApprovalKey(sessionId: sid, entryId: "tool-1")

    // Before answering, a waiting session without loaded entries falls back to "pending".
    #expect(state.shouldSynthesizePendingPlaceholder(sessionId: sid, addedCount: 0, skippedOptimistic: false))

    // Immediately after answering the sole entry (entry skipped in loop): no phantom "pending".
    state.markOptimisticallyAnswered(key)
    #expect(state.isOptimisticallyAnswered(key))
    #expect(!state.shouldSynthesizePendingPlaceholder(sessionId: sid, addedCount: 0, skippedOptimistic: true))

    // After respondToPermission succeeds and sessions.requests returns empty [] while
    // summary.permissionCount is still > 0: still no phantom "pending".
    #expect(!state.shouldSynthesizePendingPlaceholder(sessionId: sid, addedCount: 0, skippedOptimistic: false))

    // If the worker had a second unanswered entry, addedCount == 1 keeps it shown cleanly.
    #expect(!state.shouldSynthesizePendingPlaceholder(sessionId: sid, addedCount: 1, skippedOptimistic: true))

    // Once the session leaves the waiting set (even with ':' in sessionId), optimistic state clears.
    #expect(state.needsPrune(waitingSessionIds: []))
    state.prune(waitingSessionIds: [])
    #expect(!state.hasOptimisticAnswer(for: sid))
    #expect(state.shouldSynthesizePendingPlaceholder(sessionId: sid, addedCount: 0, skippedOptimistic: false))
  }

  @Test func failedAnswerRollbackRestoresNormalPlaceholderBehavior() {
    var state = SwarmApprovalRequestState()
    let key = SwarmApprovalKey(sessionId: "worker-1", entryId: "tool-1")
    state.markOptimisticallyAnswered(key)
    state.clearOptimisticallyAnswered(key)
    #expect(!state.isOptimisticallyAnswered(key))
    #expect(!state.hasOptimisticAnswer(for: "worker-1"))
    #expect(state.shouldSynthesizePendingPlaceholder(sessionId: "worker-1", addedCount: 0, skippedOptimistic: false))
  }

  @Test func laneTaskIdsPreserveBothPartsOfAnApprovalKey() {
    let first = SwarmApprovalKey(sessionId: "member-1", entryId: "tool")
    let second = SwarmApprovalKey(sessionId: "member", entryId: "1-tool")
    #expect(first.laneTaskId != second.laneTaskId)
  }

  @Test func pendingFallbackApprovalsForMultipleWorkersHaveUniqueIds() {
    let a = SwarmPendingApproval(
      memberName: "worker-a", sessionId: "sess-a", entryId: "pending", title: "Approval requested", requestedAt: 100)
    let b = SwarmPendingApproval(
      memberName: "worker-b", sessionId: "sess-b", entryId: "pending", title: "Approval requested", requestedAt: 200)
    #expect(a.id != b.id)
    #expect(a.id == SwarmApprovalKey(sessionId: "sess-a", entryId: "pending"))
    #expect(b.id == SwarmApprovalKey(sessionId: "sess-b", entryId: "pending"))
  }
}

// MARK: - #1121 Approval open target resolution tests

@Suite struct SwarmApprovalOpenResolutionTests {
  private func waitingTask(member: String, sessionId: String, entryId: String) -> SwarmLaneTask {
    SwarmLaneTask(
      id: "ask-\(sessionId)-\(entryId)",
      agentId: member,
      title: "Approval for \(member)",
      status: .waiting,
      start: 1000,
      end: nil,
      approval: SwarmPendingApproval(
        memberName: member,
        sessionId: sessionId,
        entryId: entryId,
        requestId: entryId == "pending" ? nil : "req-\(entryId)",
        title: "Approval for \(member)",
        requestedAt: 1000))
  }

  @Test func neverFallsBackToAnotherMembersWaitingApproval() {
    let workerATask = waitingTask(member: "worker-a", sessionId: "sess-a", entryId: "perm-a")

    // Worker B's approval is not loaded yet while Worker A is waiting: must wait, never open Worker A.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b",
        loaded: false
      ) == .wait)

    // Snapshot loaded and Worker B is no longer waiting: must clear, never open Worker A.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b",
        loaded: true
      ) == .clear)
  }

  @Test func matchesExactEntryAndWaitsOnPlaceholderForSpecificEntryId() {
    let workerATask = waitingTask(member: "worker-a", sessionId: "sess-a", entryId: "perm-a")
    let workerBPending = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "pending")
    let workerBExact = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "perm-b1")
    let workerBDifferent = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "perm-b2")

    // Only placeholder loaded so far for Worker B while requesting specific perm-b1: wait for details.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBPending],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b1",
        loaded: true
      ) == .wait)

    // Exact match opens Worker B's task.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBExact],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b1",
        loaded: true
      ) == .open(taskId: workerBExact.id))

    // Worker B's perm-b1 was answered and replaced by a different approval perm-b2: do not open wrong request.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBDifferent],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b1",
        loaded: true
      ) == .clear)
  }

  @Test func pendingOrNilRequestedEntryOpensOnlyThatMembersTask() {
    let workerATask = waitingTask(member: "worker-a", sessionId: "sess-a", entryId: "perm-a")
    let workerBPending = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "pending")
    let workerBReal = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "perm-b1")

    // Tapping Worker B's placeholder opens Worker B's real task once loaded.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBReal],
        requestedSessionId: "sess-b",
        requestedEntryId: "pending",
        loaded: true
      ) == .open(taskId: workerBReal.id))

    // If only Worker B's placeholder exists, opens Worker B's placeholder.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBPending],
        requestedSessionId: "sess-b",
        requestedEntryId: "pending",
        loaded: true
      ) == .open(taskId: workerBPending.id))

    // If Worker B has no waiting task, tapping Worker B's placeholder still never opens Worker A.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: "pending",
        loaded: true
      ) == .clear)

    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBReal],
        requestedSessionId: "sess-b",
        requestedEntryId: nil,
        loaded: true
      ) == .open(taskId: workerBReal.id))
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: nil,
        loaded: true
      ) == .clear)
  }
}

// MARK: - #1124 WorkflowSettingsState tests

@Suite struct WorkflowSettingsStateTests {
  private func makeSettings(suggest: Bool, agents: [(String, Bool, Bool)]) throws -> WorkflowSettings {
    let json: JSONValue = [
      "suggest": .bool(suggest),
      "agents": .array(
        agents.map {
          ["agentId": .string($0.0), "allowed": .bool($0.1), "byDefault": .bool($0.2)]
        }),
    ]
    return try json.decode()
  }

  @Test func failedAgentSaveDoesNotSuppressAnEarlierSuccess() throws {
    let a = try makeSettings(suggest: true, agents: [("a", false, true), ("b", true, true)])
    let both = try makeSettings(suggest: true, agents: [("a", false, true), ("b", false, true)])
    for failFirst in [false, true] {
      var state = WorkflowSettingsState()
      state.selectHost("host")
      let first = state.beginAgentChange(for: "host")!
      let second = state.beginAgentChange(for: "host")!
      let returning = state.beginPageLoad(for: "host")
      #expect(returning == nil && state.savingAgents)
      if failFirst { state.finishAgentChange(second, updated: nil) }
      state.finishAgentChange(first, updated: a)
      if !failFirst { state.finishAgentChange(second, updated: nil) }
      #expect(state.settings(for: "host") == a)
      #expect(!state.savingAgents)

      let old = state.beginAgentChange(for: "host")!
      let new = state.beginAgentChange(for: "host")!
      state.finishAgentChange(new, updated: both)
      state.finishAgentChange(old, updated: a)
      #expect(state.settings(for: "host") == both)
      let late = state.beginAgentChange(for: "host")!
      state.selectHost("other")
      state.selectHost("host")
      state.finishAgentChange(late, updated: a)
      #expect(state.settings(for: "host") == nil)
      #expect(!state.savingAgents)
      let reloaded = state.beginPageLoad(for: "host")
      #expect(reloaded != nil)
    }
  }

  @Test func switchingHostsRejectsLateLoadAndSaveFromPreviousHost() throws {
    let settingsA = try makeSettings(suggest: true, agents: [("claude-a", true, true)])
    let settingsB = try makeSettings(suggest: false, agents: [("codex-b", true, true)])
    var state = WorkflowSettingsState()

    let loadA = state.beginRequest(for: "host-a", clearExisting: true)
    // User switches to host B before host A's load finishes.
    state.selectHost("host-b")
    let loadB = state.beginRequest(for: "host-b", clearExisting: true)
    let appliedB = state.apply(settingsB, for: loadB)
    #expect(appliedB)
    #expect(state.settings(for: "host-b") == settingsB)
    #expect(state.settings(for: "host-a") == nil)

    // Host A's late/cancelled load response must not overwrite host B.
    let appliedLateA = state.apply(settingsA, for: loadA)
    let appliedCancelledA = state.apply(settingsA, for: loadA, isCancelled: true)
    #expect(!appliedLateA)
    #expect(!appliedCancelledA)
    #expect(state.settings(for: "host-b") == settingsB)
    #expect(!state.shouldReportFailure(for: loadA))

    // Start a save on host B, then switch back to host A before it returns.
    let saveB = state.beginRequest(for: "host-b", clearExisting: false)
    state.selectHost("host-a")
    #expect(state.settings(for: "host-a") == nil)
    #expect(state.settings(for: "host-b") == nil)
    let loadA2 = state.beginRequest(for: "host-a", clearExisting: true)
    let appliedA2 = state.apply(settingsA, for: loadA2)
    #expect(appliedA2)

    // Late save response or failure from host B is discarded.
    let appliedLateSaveB = state.apply(settingsB, for: saveB)
    #expect(!appliedLateSaveB)
    #expect(!state.shouldReportFailure(for: saveB))
    #expect(state.settings(for: "host-a") == settingsA)
  }

  @Test func outOfOrderResponsesOnSameHostAndRoundTripSwitchesAreRejected() throws {
    let first = try makeSettings(suggest: true, agents: [("claude", true, true)])
    let second = try makeSettings(suggest: false, agents: [("claude", false, true)])
    var state = WorkflowSettingsState()

    let req1 = state.beginRequest(for: "host-a")
    let req2 = state.beginRequest(for: "host-a")

    // Older toggle settles after newer toggle: rejected.
    let appliedReq1 = state.apply(first, for: req1)
    let appliedReq2 = state.apply(second, for: req2)
    #expect(!appliedReq1)
    #expect(appliedReq2)
    #expect(state.settings(for: "host-a") == second)

    // Round trip A -> B -> A invalidates an older A request.
    let staleA = state.beginRequest(for: "host-a")
    state.selectHost("host-b")
    state.selectHost("host-a")
    let freshA = state.beginRequest(for: "host-a", clearExisting: true)
    let appliedStaleA = state.apply(second, for: staleA)
    let appliedFreshA = state.apply(first, for: freshA)
    #expect(!appliedStaleA)
    #expect(appliedFreshA)
    #expect(state.settings(for: "host-a") == first)
  }

  @Test func externalUpdateAppliesOnlyToActiveHostAndInvalidatesOlderLoads() throws {
    let initialA = try makeSettings(suggest: true, agents: [("claude", false, false)])
    let updatedA = try makeSettings(suggest: true, agents: [("claude", true, false)])
    let settingsB = try makeSettings(suggest: false, agents: [("codex", true, true)])
    var state = WorkflowSettingsState()

    let loadA = state.beginRequest(for: "host-a", clearExisting: true)
    let appliedExtA = state.applyExternalUpdate(updatedA, forHostId: "host-a")
    #expect(appliedExtA)
    #expect(state.settings(for: "host-a") == updatedA)
    // Earlier in-flight load cannot clobber the child page's newer update.
    let appliedOldLoadA = state.apply(initialA, for: loadA)
    #expect(!appliedOldLoadA)
    #expect(state.settings(for: "host-a") == updatedA)

    // Switching to host B rejects any late child-page save from host A.
    state.selectHost("host-b")
    let loadB = state.beginRequest(for: "host-b", clearExisting: true)
    let appliedLoadB = state.apply(settingsB, for: loadB)
    #expect(appliedLoadB)
    let appliedLateExtA = state.applyExternalUpdate(updatedA, forHostId: "host-a")
    #expect(!appliedLateExtA)
    #expect(state.settings(for: "host-b") == settingsB)
  }
}

// MARK: - #1122 SuggestionToolLoadPolicy tests

@Suite struct SuggestionToolLoadPolicyTests {
  private func makeSuggestion(
    id: String = "wfs-aaaaaaaaaaaa",
    answerKind: String,
    tools: [(ref: String, setup: String)]
  ) throws -> WorkflowSuggestion {
    let json: JSONValue = [
      "id": .string(id),
      "sessionId": "sess-1",
      "purpose": "start",
      "source": ["kind": "library", "workflowId": "wf-1"],
      "workflow": [
        "format": 1,
        "name": "Ship fix",
        "sendBackLimit": 3,
        "steps": [
          [
            "id": "s1",
            "name": "Build",
            "prompt": "Implement",
            "by": "agent",
            "handIn": "note",
            "outcomes": [],
            "youReview": false,
            "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ]
        ],
      ],
      "hash": "abc",
      "approves": false,
      "task": "Fix bug",
      "agentId": "claude-code",
      "tools": .array(
        tools.map {
          ["kind": "mcp", "ref": .string($0.ref), "title": .string($0.ref), "setup": .string($0.setup)]
        }),
      "facts": ["runs": 1],
      "answer": ["kind": .string(answerKind)],
      "createdAt": 1000,
    ]
    return try json.decode()
  }

  @Test func reconsideringDeclinedCardWithToolsTriggersToolLoad() throws {
    let declined = try makeSuggestion(answerKind: "declined", tools: [("linear", "sign-in")])
    let waiting = try makeSuggestion(answerKind: "waiting", tools: [("linear", "sign-in")])

    // Initial declined card skips tool loading.
    #expect(
      !SuggestionToolLoadPolicy.needsToolLoad(
        previous: nil, incoming: declined, hasMarketplace: false, hasConnections: false))
    #expect(!SuggestionToolLoadPolicy.needsSignInConnections(in: [declined]))

    // Reconsidering the declined card (previous already exists!) MUST trigger tool loading,
    // both when state was never loaded and when refreshing previously loaded state.
    #expect(
      SuggestionToolLoadPolicy.needsToolLoad(
        previous: declined, incoming: waiting, hasMarketplace: false, hasConnections: false))
    #expect(
      SuggestionToolLoadPolicy.needsToolLoad(
        previous: declined, incoming: waiting, hasMarketplace: true, hasConnections: true))
    #expect(SuggestionToolLoadPolicy.needsSignInConnections(in: [waiting]))
  }

  @Test func keysToolAndMissingConnectionsStillTriggerLoadWhileSteadyWaitingSkipsDuplicateLoad() throws {
    let keysDeclined = try makeSuggestion(answerKind: "declined", tools: [("github", "keys")])
    let keysWaiting = try makeSuggestion(answerKind: "waiting", tools: [("github", "keys")])
    let signInWaiting = try makeSuggestion(answerKind: "waiting", tools: [("linear", "sign-in")])
    let noToolsWaiting = try makeSuggestion(answerKind: "waiting", tools: [])

    #expect(
      SuggestionToolLoadPolicy.needsToolLoad(
        previous: keysDeclined, incoming: keysWaiting, hasMarketplace: false, hasConnections: false))
    #expect(!SuggestionToolLoadPolicy.needsSignInConnections(in: [keysWaiting]))

    // Already waiting with keys tool and marketplace loaded: no redundant load needed.
    #expect(
      !SuggestionToolLoadPolicy.needsToolLoad(
        previous: keysWaiting, incoming: keysWaiting, hasMarketplace: true, hasConnections: false))

    // Already waiting with sign-in tool, marketplace loaded, but connections not loaded yet: must load.
    #expect(
      SuggestionToolLoadPolicy.needsToolLoad(
        previous: signInWaiting, incoming: signInWaiting, hasMarketplace: true, hasConnections: false))
    #expect(
      !SuggestionToolLoadPolicy.needsToolLoad(
        previous: signInWaiting, incoming: signInWaiting, hasMarketplace: true, hasConnections: true))

    // Waiting card with no tools never triggers tool loading.
    #expect(
      !SuggestionToolLoadPolicy.needsToolLoad(
        previous: nil, incoming: noToolsWaiting, hasMarketplace: false, hasConnections: false))
  }
}
