import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotWorkRetryTests {
  private let notice: JSONObject = [
    "kind": "notice", "id": "failure", "title": "Stopped", "severity": "error", "cause": "turn_failed",
  ]
  private let kept: JSONObject = [
    "kind": "notice", "id": "kept", "severity": "info", "title": "Worktree kept",
  ]

  private func summary(_ reason: String = "limit") throws -> SessionSummary {
    let json: JSONValue = [
      "id": "work", "agentId": "codex", "projectPath": "/project", "scratch": false,
      "status": "closed", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 42,
      "origin": "bot_work", "missing": false, "canRetryBotWorkWithAgent": true,
      "lastTurn": ["reason": .string(reason), "endedAt": 40, "error": "Limit reached"],
      "plan": ["done": 4, "total": 6],
    ]
    return try json.decode()
  }

  private func thread(_ entries: [JSONObject] = []) throws -> ThreadState {
    let view: JSONObject = [
      "id": "work", "agentId": "codex", "projectPath": "/project", "status": "closed",
      "config": [], "commands": [], "createdAt": 1, "updatedAt": 42, "origin": "bot_work",
      "queue": [], "queuePaused": false,
    ]
    return try ThreadState(snapshot: SessionSnapshot(session: view, entries: entries, seq: 3, older: 10))
  }

  @Test func retryCapabilitiesAndActivitySurviveTheSummaryCache() throws {
    var work = try summary()
    work.supportsTargetedRetry = true
    work.workPending = true
    work.botDeliveryAt = 30
    work.botResumedAt = 35
    let saved = try JSONEncoder().encode(work)
    let restored = try JSONDecoder().decode(SessionSummary.self, from: saved)
    #expect(restored == work)
    #expect(restored.canRetryBotWorkWithAgent == true)
    #expect(try thread([notice]).botWorkFailure(restored) == nil)
  }

  @Test func retrySurvivesAPagedOutFailureButNeverInfersOneFromProgress() throws {
    var work = try summary()
    #expect(try thread([notice, kept]).botWorkFailure(work) == .notice("failure"))
    #expect(try thread([kept]).botWorkFailure(work) != nil)
    #expect(try thread().botWorkFailure(work) != nil)
    work.canRetryBotWorkWithAgent = nil
    #expect(try thread([kept]).botWorkFailure(work) == nil)
    work.canRetryBotWorkWithAgent = true
    work.lastTurn = nil
    #expect(try thread([kept]).botWorkFailure(work) == nil)
  }

  @Test func currentTurnAndApprovalsOverrideAnOlderFailure() throws {
    let failed = try thread([notice, kept])
    for reason in ["cancelled", "end_turn", "refusal", "max_tokens", "other"] {
      #expect(try failed.botWorkFailure(summary(reason)) == nil)
    }
    var work = try summary()
    work.permissionCount = 1
    #expect(failed.botWorkFailure(work) == nil)
    work.permissionCount = 0
    work.missing = true
    #expect(failed.botWorkFailure(work) == nil)
    work.missing = false
    work.turnStartedAt = 50
    #expect(failed.botWorkFailure(work) == nil)
  }
}

extension BotWorkRetryTests {
  private var other: JSONValue {
    [
      "id": "codex~other", "name": "Codex", "state": "ready", "limits": [],
      "account": ["kind": "subscription", "label": "Other", "id": "workspace-b"],
    ]
  }

  private func target(_ agent: AgentStatus) -> BotWorkRetry.Target? {
    BotWorkRetry.Target(
      agent: agent, current: "codex", custom: nil, officialDisabled: false, model: nil, limits: agent.limits, now: 50)
  }

  private func attempt(_ entries: [JSONObject]) throws -> BotWorkRetry {
    let thread = try thread(entries)
    let work = try summary()
    return try #require(BotWorkRetry(thread: thread, summary: work, seq: 3, connection: 1, generation: 2))
  }

  @Test func newWorkOrADismissedFailureVetoesASummary() throws {
    let work = try summary()
    let reply: JSONObject = ["kind": "agent", "id": "reply", "markdown": "Done", "attachments": [], "streaming": false]
    let end: JSONObject = ["kind": "turn_end", "id": "end", "stopReason": "end_turn", "durationMs": 22]
    var dismissed = notice
    dismissed["dismissed"] = true
    for tail in [reply, end, dismissed] {
      #expect(try thread([notice, tail, kept]).botWorkFailure(work) == nil)
    }
    for patch: JSONObject in [
      ["heldOutside": true], ["status": "starting"], ["status": "running"],
      ["status": "awaiting_permission"], ["agentId": "another"], ["updatedAt": 43], ["turnStartedAt": 43],
    ] {
      var changed = try thread([kept])
      try changed.apply([.sessionUpdate(patch)])
      #expect(changed.botWorkFailure(work) == nil)
    }
  }

  @Test func staleMenuCannotFollowAReusedNoticeOrAnotherConnection() throws {
    let original = try attempt([notice])
    let page = try thread([notice])
    var work = try summary()
    #expect(!original.matches(BotWorkRetry(thread: page, summary: work, seq: 4, connection: 1, generation: 2)))
    #expect(!original.matches(BotWorkRetry(thread: page, summary: work, seq: 3, connection: 2, generation: 2)))
    #expect(!original.matches(BotWorkRetry(thread: page, summary: work, seq: 3, connection: 1, generation: 3)))
    work.lastTurn?.endedAt = 41
    #expect(!original.matches(BotWorkRetry(thread: page, summary: work, seq: 3, connection: 1, generation: 2)))
    work.canRetryBotWorkWithAgent = nil
    #expect(page.botWorkFailure(work) == nil)
  }

  @Test func anotherAccountMustStillBeUsable() throws {
    var agent: AgentStatus = try other.decode()
    let chosen = try #require(target(agent))
    agent.account?.id = "workspace-c"
    #expect(target(agent) != chosen)
    agent.limits = [
      PlanLimit(window: "5h", label: "Window", usedPercent: 100, resetsAt: 500, state: .reached, observedAt: 49)
    ]
    #expect(target(agent) == nil)
    agent.limits = []
    agent.signIn = "required"
    #expect(target(agent) == nil)
    agent.signIn = "signed-in"
    agent.id = "codex"
    #expect(target(agent) == nil)
  }

  private func executionHost(
    _ work: SessionSummary, entries: [JSONObject], agents: [JSONValue]? = nil, error: HostRequestError? = nil
  ) throws -> CallRecorder {
    let page = try thread(entries)
    return CallRecorder(
      [
        "agents.list": .array(agents ?? [other]), "agentProviders.listAll": [:],
        "sessions.snapshot": [
          "session": .object(page.sessionJSON), "entries": .array(entries.map(JSONValue.object)), "seq": 3,
        ],
        "sessions.summary": ["summary": try JSONValue(encoding: work)],
      ], errors: error.map { ["sessions.retry": $0] } ?? [:])
  }

  @Test(arguments: ["empty", "wakeup", "dismissed"])
  func limitBackupRetriesOnceWithoutAnActionableNotice(_ kind: String) async throws {
    var work = try summary()
    work.origin = .user
    work.supportsTargetedRetry = true
    var entry = notice
    if kind == "dismissed" { entry["dismissed"] = true }
    if kind == "wakeup" { entry["cause"] = nil }
    let page = try thread(kind == "empty" ? [] : [entry])
    let card = page.retryableNotice(allowLatePlan: true)
    #expect(card == nil)
    let failure = RetryTarget(notice: card, summary: work, status: .closed)
    let host = CallRecorder(["sessions.retry": "started"])
    let accepted = try await HostClient(channel: host).retry("work", switchingTo: "backup", failure: failure)
    #expect(accepted)
    #expect(host.requests.count == 1)
    #expect(host.last?.params == ["sessionId": "work", "switchAgent": ["agentId": "backup", "provider": nil]])
    work.lastTurn?.reason = .failed
    #expect(RetryTarget(notice: card, summary: work, status: .closed) == .stale)
  }

  @Test @MainActor func limitBackupRejectsAReplacedNotice() async throws {
    var work = try summary()
    work.supportsTargetedRetry = true
    var card = notice
    card["retryTurnId"] = "first"
    let original = try #require(
      BotWorkRetry(thread: thread([card]), summary: work, seq: 3, connection: 1, generation: 2))
    card["retryTurnId"] = "second"
    let host = try executionHost(work, entries: [card])
    let chosen = try #require(target(try other.decode()))
    do {
      try await original.submit(using: HostClient(channel: host), target: chosen) { true }
      Issue.record("Expected a stale retry")
    } catch {
      #expect(error as? BotWorkRetry.Failure == .changed)
    }
    #expect(!host.requests.contains { $0.method == "sessions.retry" })
  }

  @Test func userRetryKeepsItsTargetAcrossLatePlansAndRepeatedTaps() async throws {
    var work = try summary("failed")
    work.origin = .user
    work.supportsTargetedRetry = true
    let plan: JSONObject = ["kind": "plan", "id": "p", "items": []]
    var card = notice
    card["retryTurnId"] = "turn-a"
    let page = try thread([card, plan])
    #expect(page.retryableNotice() == nil)
    let clicked = RetryTarget(notice: page.retryableNotice(allowLatePlan: true), summary: work, status: .closed)
    card["retryTurnId"] = "turn-b"
    let next = try thread([card, plan]).retryableNotice(allowLatePlan: true)
    #expect(clicked != RetryTarget(notice: next, summary: work, status: .closed))
    var state = SessionRetryState()
    let began = state.begin()
    let repeated = state.begin()
    #expect(began && !repeated)
    let host = CallRecorder(["sessions.retry": "skipped"])
    let client = HostClient(channel: host)
    let accepted = try await client.retry(work.id, failure: clicked)
    #expect(!accepted)
    state.finish()
    #expect(!state.retrying)
    #expect(host.requests.count == 1)
    #expect(host.last?.params["failure"] == ["noticeId": "failure", "turnId": "turn-a"])
    let saved = try thread([notice]).retryableNotice()
    #expect(
      RetryTarget(notice: saved, summary: work, status: .ready) == .failure(noticeId: "failure", turnId: "legacy-40"))
    work.supportsTargetedRetry = nil
    try await client.retry(work.id, failure: RetryTarget(notice: next, summary: work, status: .ready))
    #expect(host.last?.params == ["sessionId": "work"])
  }

  @Test @MainActor func delayedRetryPinsTheFailedTurnEvenWhenSwitchingAccounts() async throws {
    var card = notice
    card["retryTurnId"] = "turn-a"
    let entries = [card, kept]
    var json = try #require(try JSONValue(encoding: summary("failed")).objectValue)
    json["supportsTargetedRetry"] = true
    let work: SessionSummary = try JSONValue.object(json).decode()
    let retry = try #require(
      BotWorkRetry(thread: thread(entries), summary: work, seq: 3, connection: 1, generation: 2))
    for choice in [nil, target(try other.decode())] {
      let host = try executionHost(work, entries: entries)
      do {
        try await retry.submit(using: HostClient(channel: host), target: choice) { true }
        Issue.record("Expected an unconfirmed retry")
      } catch {
        #expect(error as? BotWorkRetry.Failure == .unconfirmed)
      }
      let request = try #require(host.requests.first { $0.method == "sessions.retry" })
      #expect(request.params["failure"] == ["noticeId": "failure", "turnId": "turn-a"])
      #expect((request.params["switchAgent"] != nil) == (choice != nil))
    }
  }

  @Test @MainActor func sameTurnNoticeRefinesTheSummaryWithoutSendingANewPrompt() async throws {
    let original = try attempt([kept])
    let chosen = try #require(target(try other.decode()))
    let host = try executionHost(summary(), entries: [notice, kept])
    // A void response without a changed summary is not evidence that work started.
    do {
      try await original.submit(using: HostClient(channel: host), target: chosen) { true }
      Issue.record("Expected an unconfirmed retry")
    } catch {
      #expect(error as? BotWorkRetry.Failure == .unconfirmed)
    }
    let writes = host.requests.filter { $0.method == "sessions.retry" }
    #expect(writes.count == 1)
    #expect(writes.first?.params == ["sessionId": "work", "switchAgent": ["agentId": "codex~other", "provider": nil]])
    #expect(
      host.requests.allSatisfy {
        ["agents.list", "agentProviders.listAll", "sessions.snapshot", "sessions.summary", "sessions.retry"].contains(
          $0.method)
      })
  }

  @Test @MainActor func recheckStopsOnNewWorkCancellationLostPermissionAndAccountChanges() async throws {
    let original = try attempt([kept])
    let chosen = try #require(target(try other.decode()))
    var later = try summary()
    later.lastTurn?.endedAt = 41
    var revoked = try summary()
    revoked.canRetryBotWorkWithAgent = false
    var replaced: AgentStatus = try other.decode()
    replaced.account?.id = "workspace-c"
    let reply: JSONObject = ["kind": "agent", "id": "reply", "markdown": "Done", "attachments": [], "streaming": false]
    let hosts = try [
      executionHost(later, entries: [notice, kept]), executionHost(summary("cancelled"), entries: [notice]),
      executionHost(revoked, entries: [notice]), executionHost(summary(), entries: [notice, reply]),
      executionHost(summary(), entries: [notice], agents: [JSONValue(encoding: replaced)]),
    ]
    for host in hosts {
      do {
        try await original.submit(using: HostClient(channel: host), target: chosen) { true }
        Issue.record("Expected a refusal")
      } catch {
        #expect(error is BotWorkRetry.Failure)
      }
      #expect(!host.requests.contains { $0.method == "sessions.retry" })
    }
  }

  @Test @MainActor func aDisconnectBeforeSendingAndATimeoutAfterSendingNeverResend() async throws {
    let original = try attempt([kept])
    let chosen = try #require(target(try other.decode()))
    let timeout = HostRequestError(code: "timeout", message: "Timed out")
    let host = try executionHost(summary(), entries: [kept], error: timeout)
    let client = HostClient(channel: host)
    do {
      try await original.submit(using: client, target: chosen) { host.requests.isEmpty }
      Issue.record("Expected a stale connection")
    } catch {
      #expect(error as? BotWorkRetry.Failure == .changed)
    }
    #expect(!host.requests.contains { $0.method == "sessions.retry" })
    do {
      try await original.submit(using: client, target: chosen) { true }
      Issue.record("Expected a timeout")
    } catch {
      #expect((error as? HostRequestError)?.code == "timeout")
    }
    #expect(host.requests.count { $0.method == "sessions.retry" } == 1)
  }
}

extension BotWorkRetryTests {
  @Test func removedBranchAllowsOnlyAnExplicitFailureCardRetry() throws {
    var work = try summary()
    let gone: JSONValue = ["state": "gone", "path": "/project/work", "base": "dev", "baseOid": "", "branch": "work"]
    work.worktree = try gone.decode()
    #expect(try thread([kept]).botWorkFailure(work) == nil)
    let page = try thread([notice, kept])
    let retry = try #require(BotWorkRetry(thread: page, summary: work, seq: 3, connection: 1, generation: 2))
    #expect(retry.failure == .notice("failure"))
    #expect(retry.recreatesWorktree)
    work.worktree?.state = "missing"
    #expect(try thread([notice, kept]).botWorkFailure(work) == nil)
    work.worktree?.state = "ready"
    #expect(try thread([kept]).botWorkFailure(work) == .summary)
  }

  @Test @MainActor func cardAndBarShareOneRetryUntilTheNewTurnArrives() async throws {
    struct ExecutionHost: HostChannel {
      let recorder: CallRecorder
      let started: JSONValue

      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        if method == "sessions.summary", recorder.last?.method == "sessions.retry" { return started }
        return try await recorder.request(method, params)
      }

      func messages() -> AsyncStream<ChannelMessage> { recorder.messages() }
    }

    var running = try summary()
    running.status = .running
    running.agentId = "codex~other"
    running.lastTurn = nil
    let host = try executionHost(summary(), entries: [notice, kept])
    let client = HostClient(
      channel: ExecutionHost(recorder: host, started: ["summary": try JSONValue(encoding: running)]))
    let bar = try attempt([kept])
    let card = try attempt([notice, kept])
    let chosen = try #require(target(try other.decode()))
    var state = SessionRetryState()
    let first = state.begin()
    let second = state.begin()
    #expect(first && !second)
    try await bar.submit(using: client, target: chosen) { bar.matches(card) }
    state.finish(accepted: bar)
    #expect(state.alreadySubmitted(card))
    #expect(!state.retrying)
    #expect(host.requests.count { $0.method == "sessions.retry" } == 1)
  }
}

extension BotWorkRetryTests {
  @Test @MainActor func sameNameAccountsRetryTheKeptTurnOnTheChosenTarget() async throws {
    var work = try summary()
    let tree: JSONValue = ["state": "ready", "path": "/project/work", "base": "dev", "baseOid": "", "branch": "work"]
    work.worktree = try tree.decode()
    let page = try thread([kept])
    let retry = try #require(BotWorkRetry(thread: page, summary: work, seq: 3, connection: 1, generation: 2))
    #expect(retry.failure == .summary)
    #expect(!retry.recreatesWorktree)
    #expect(work.plan?.done == 4 && work.plan?.total == 6)

    for kind in ["account", "api_key"] {
      let label = kind == "account" ? "ChatGPT Team" : "API key"
      let agents = ["a", "b", "c"].map { suffix -> JSONValue in
        [
          "id": .string("codex~" + suffix), "name": "Codex", "state": "ready", "limits": [],
          "account": [
            "kind": .string(kind), "label": suffix == "c" ? "Other" : .string(label),
            "id": .string("workspace-" + suffix),
          ],
        ]
      }
      let accounts: [AgentStatus] = try agents.map { try $0.decode() }
      let targets = accounts.compactMap(target)
      try #require(targets.count == 3)
      func numbers(_ choices: [BotWorkRetry.Target]) -> [String: Int] {
        let labels = Dictionary(uniqueKeysWithValues: choices.map { ($0.id, ($0.name, $0.account?.label ?? "")) })
        return BotWorkRetry.Target.accountNumbers(for: labels)
      }
      let slots = numbers(targets)
      #expect(slots == ["codex~a": 1, "codex~b": 2])
      #expect(numbers(targets.reversed()) == slots)
      #expect(numbers([targets[0], targets[2]]).isEmpty)
      for (index, agent) in accounts.prefix(2).enumerated() {
        let chosen = try #require(targets.first { slots[$0.id] == index + 1 })
        let host = try executionHost(work, entries: [notice, kept], agents: agents.reversed())
        do {
          try await retry.submit(using: HostClient(channel: host), target: chosen) { true }
          Issue.record("Expected no acknowledgement from the unchanged summary")
        } catch {
          #expect(error as? BotWorkRetry.Failure == .unconfirmed)
        }
        let writes = host.requests.filter { $0.method == "sessions.retry" }
        #expect(writes.count == 1)
        #expect(
          writes.first?.params == [
            "sessionId": "work", "switchAgent": ["agentId": .string(agent.id), "provider": nil],
          ])
      }
    }
  }

  @Test func removedWorktreeAlsoNeedsRecreationAfterStartupFailure() throws {
    var work = try summary()
    work.status = .failed
    work.lastTurn = nil
    var page = try thread()
    try page.apply([.sessionUpdate(["status": "failed"])])
    let tree: JSONValue = ["state": "gone", "path": "/project/work", "base": "dev", "baseOid": "", "branch": "work"]
    work.worktree = try tree.decode()
    func retry() -> BotWorkRetry? {
      BotWorkRetry(thread: page, summary: work, seq: 3, connection: 1, generation: 2)
    }
    let startup = try #require(retry())
    #expect(startup.failure == .startup)
    #expect(startup.recreatesWorktree)
    work.worktree?.state = "ready"
    #expect(retry()?.recreatesWorktree == false)
    #expect(!startup.matches(retry()))
    work.worktree?.state = "gone"
    work.worktree?.branch = ""
    #expect(retry() == nil)
  }

  @Test(arguments: ["failed", "limit"])
  @MainActor func agentStoppedNoticeDisallowsSameAccountRetry(_ reason: String) async throws {
    let stopped: JSONObject = [
      "kind": "notice", "id": "stopped", "title": "Agent stopped", "severity": "error", "cause": "agent_stopped",
    ]
    let work = try summary(reason)
    let retry = try #require(
      BotWorkRetry(thread: thread([stopped, kept]), summary: work, seq: 3, connection: 1, generation: 2))
    #expect(retry.failure == .notice("stopped"))
    #expect(!retry.allowsSameAccountRetry)

    let failedRetry = try #require(
      BotWorkRetry(thread: thread([notice, kept]), summary: work, seq: 3, connection: 1, generation: 2))
    #expect(failedRetry.allowsSameAccountRetry)

    let summaryOnly = try #require(
      BotWorkRetry(thread: thread([kept]), summary: work, seq: 3, connection: 1, generation: 2))
    #expect(!summaryOnly.allowsSameAccountRetry)
    #expect(summaryOnly.matches(retry))

    var startupWork = work
    startupWork.status = .failed
    startupWork.lastTurn = nil
    var startupThread = try thread()
    try startupThread.apply([.sessionUpdate(["status": "failed"])])
    let startupRetry = try #require(
      BotWorkRetry(thread: startupThread, summary: startupWork, seq: 3, connection: 1, generation: 2))
    #expect(startupRetry.allowsSameAccountRetry)

    let host = try executionHost(work, entries: [stopped, kept])
    do {
      try await retry.submit(using: HostClient(channel: host), target: nil) { true }
      Issue.record("Expected same-account retry to be refused after agent_stopped")
    } catch {
      #expect(error as? BotWorkRetry.Failure == .changed)
    }
    #expect(!host.requests.contains { $0.method == "sessions.retry" })

    let chosen = try #require(target(try other.decode()))
    do {
      try await retry.submit(using: HostClient(channel: host), target: chosen) { true }
      Issue.record("Expected an unconfirmed retry")
    } catch {
      #expect(error as? BotWorkRetry.Failure == .unconfirmed)
    }
    let writes = host.requests.filter { $0.method == "sessions.retry" }
    #expect(writes.count == 1)
    #expect(writes.first?.params["switchAgent"] != nil)
  }
}
