import Foundation
import Testing

@testable import YuyuKit

@Suite struct SessionStartFailureTests {
  @Test func sessionErrorDecodesCanStartOverAndDefaultsNilOnOlderHosts() throws {
    let modern = try JSONDecoder().decode(
      SessionError.self,
      from: Data(#"{"message":"Folder moved","detail":"ENOENT","canStartOver":true}"#.utf8)
    )
    #expect(modern == SessionError(message: "Folder moved", detail: "ENOENT", canStartOver: true))

    let legacy = try JSONDecoder().decode(
      SessionError.self,
      from: Data(#"{"message":"Program missing"}"#.utf8)
    )
    #expect(legacy == SessionError(message: "Program missing", detail: nil, canStartOver: nil))
  }

  @Test func retryWithStartOverSendsStartOverFlagOnly() async throws {
    let host = CallRecorder(["sessions.retry": .null])
    let accepted = try await HostClient(channel: host).retry("sess-1", startOver: true)
    #expect(accepted)
    #expect(host.requests.count == 1)
    #expect(host.last?.method == "sessions.retry")
    #expect(host.last?.params == ["sessionId": "sess-1", "startOver": true])
  }

  @Test func archivingTheProjectHidesBothActionsUntilRestored() {
    func failure(projectArchived: Bool, sessionArchived: Bool = false) -> SessionStartFailure {
      SessionStartFailure.resolve(
        status: .failed, origin: .user, isBotWork: false,
        error: SessionError(message: "Folder moved", detail: "ENOENT", canStartOver: true),
        isOnline: true, isArchived: sessionArchived, isProjectArchived: projectArchived,
        worktreeUnreadable: false, agentRemoved: false
      )
    }

    let readOnly = SessionStartFailure.failed(
      .init(message: "Folder moved", detail: "ENOENT", showRetry: false, showStartOver: false))
    #expect(failure(projectArchived: true) == readOnly)
    #expect(
      failure(projectArchived: false)
        == .failed(.init(message: "Folder moved", detail: "ENOENT", showRetry: true, showStartOver: true)))
    #expect(failure(projectArchived: false, sessionArchived: true) == readOnly)
  }

  @Test func resolveCoversRegularFailedCanStartOverAuthRequiredBotWorkOfflineArchivedRemovedAndFallback() {
    let baseError = SessionError(message: "Context limit", detail: "stderr line")

    // Regular failed without canStartOver (older hosts)
    #expect(
      SessionStartFailure.resolve(
        status: .failed, origin: .user, isBotWork: false, error: baseError,
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
      )
        == .failed(.init(message: "Context limit", detail: "stderr line", showRetry: true, showStartOver: false))
    )

    // Regular failed with canStartOver
    #expect(
      SessionStartFailure.resolve(
        status: .failed, origin: .user, isBotWork: false,
        error: SessionError(message: "Folder moved", detail: "ENOENT", canStartOver: true),
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
      )
        == .failed(.init(message: "Folder moved", detail: "ENOENT", showRetry: true, showStartOver: true))
    )

    // Missing or blank message uses fallback
    let blank = SessionStartFailure.resolve(
      status: .failed, origin: .user, isBotWork: false, error: SessionError(message: "  "),
      isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
    )
    #expect(blank == .failed(.init(message: nil, detail: nil, showRetry: true, showStartOver: false)))
    if case .failed(let card) = blank { #expect(card.usesFallbackMessage) }

    // hideAccountNames masks error message and detail like BotWorkReason
    #expect(
      SessionStartFailure.resolve(
        status: .failed, origin: .user, isBotWork: false, error: baseError,
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false,
        hideAccountNames: true
      )
        == .failed(.init(message: nil, detail: nil, showRetry: true, showStartOver: false))
    )

    // authRequired maps to signedOut
    #expect(
      SessionStartFailure.resolve(
        status: .authRequired, origin: .user, isBotWork: false, error: nil,
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
      ) == .signedOut
    )

    // Bot work and subagent do not duplicate
    #expect(
      SessionStartFailure.resolve(
        status: .failed, origin: .botWork, isBotWork: true, error: baseError,
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
      ) == .none
    )
    #expect(
      SessionStartFailure.resolve(
        status: .failed, origin: .subagent, isBotWork: false, error: baseError,
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
      ) == .none
    )

    // Offline, archived, unreadable worktree, removed agent keep card without buttons
    let startOverErr = SessionError(message: "Folder moved", detail: nil, canStartOver: true)
    for flags in [
      (false, false, false, false),
      (true, true, false, false),
      (true, false, true, false),
      (true, false, false, true),
    ] {
      #expect(
        SessionStartFailure.resolve(
          status: .failed, origin: .user, isBotWork: false, error: startOverErr,
          isOnline: flags.0, isArchived: flags.1, worktreeUnreadable: flags.2, agentRemoved: flags.3
        )
          == .failed(.init(message: "Folder moved", detail: nil, showRetry: false, showStartOver: false))
      )
    }

    // Status recovered -> card disappears
    #expect(
      SessionStartFailure.resolve(
        status: .ready, origin: .user, isBotWork: false, error: nil,
        isOnline: true, isArchived: false, worktreeUnreadable: false, agentRemoved: false
      ) == .none
    )
  }

  private func makeAgent(
    id: String,
    name: String,
    harnessId: String,
    harnessName: String
  ) throws -> AgentStatus {
    let json: JSONValue = [
      "id": .string(id),
      "name": .string(name),
      "state": "ready",
      "limits": [],
      "harnessId": .string(harnessId),
      "harnessName": .string(harnessName),
    ]
    return try json.decode()
  }

  @Test func displayAgentNameHidesCustomNamesBehindHarnessWhenEnabled() throws {
    let agents = [
      try makeAgent(
        id: "claude-code",
        name: "Claude Code (Home)",
        harnessId: "claude-code",
        harnessName: "Claude Code"
      ),
      try makeAgent(
        id: "claude-code~work",
        name: "Claude Code (Work)",
        harnessId: "claude-code",
        harnessName: "Claude Code"
      ),
    ]
    let fallback: (String?) -> String = { id in
      guard let id else { return "the agent" }
      return agents.first(where: { $0.id == id })?.name ?? "the agent"
    }

    let homeHidden = SessionStartFailure.displayAgentName(
      agentId: "claude-code", agents: agents, hideAccountNames: true, fallbackAgentName: fallback
    )
    let workHidden = SessionStartFailure.displayAgentName(
      agentId: "claude-code~work", agents: agents, hideAccountNames: true, fallbackAgentName: fallback
    )
    #expect(homeHidden == "Claude Code")
    #expect(workHidden == "Claude Code")
  }

  @Test func displayAgentNameShowsRegisteredAccountNamesWhenHideDisabled() throws {
    let agents = [
      try makeAgent(
        id: "claude-code",
        name: "Claude Code (Home)",
        harnessId: "claude-code",
        harnessName: "Claude Code"
      ),
      try makeAgent(
        id: "claude-code~work",
        name: "Claude Code (Work)",
        harnessId: "claude-code",
        harnessName: "Claude Code"
      ),
    ]
    let fallback: (String?) -> String = { id in
      guard let id else { return "the agent" }
      return agents.first(where: { $0.id == id })?.name ?? "the agent"
    }

    let homeVisible = SessionStartFailure.displayAgentName(
      agentId: "claude-code", agents: agents, hideAccountNames: false, fallbackAgentName: fallback
    )
    let workVisible = SessionStartFailure.displayAgentName(
      agentId: "claude-code~work", agents: agents, hideAccountNames: false, fallbackAgentName: fallback
    )
    let unknownVisible = SessionStartFailure.displayAgentName(
      agentId: "claude-code~gone", agents: agents, hideAccountNames: false, fallbackAgentName: fallback
    )
    #expect(homeVisible == "Claude Code (Home)")
    #expect(workVisible == "Claude Code (Work)")
    #expect(homeVisible != workVisible)
    #expect(unknownVisible == "the agent")
  }
}
