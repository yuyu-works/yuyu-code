import Testing

@testable import YuyuKit

@MainActor
@Suite struct MarketLoginTests {
  private func receipt(
    _ id: String?, server: String = "notes", error: String? = nil
  ) throws -> MarketConnectionChange {
    var event: JSONObject = [
      "type": "market.connectionChanged", "serverId": .string(server), "connection": ["state": "connected"],
    ]
    if let id { event["loginId"] = .string(id) }
    if let error { event["error"] = .string(error) }
    return try #require(MarketConnectionChange(event: .object(event)))
  }

  @Test func cancellationBeforeStartWinsOverSavedConnection() throws {
    let login = MarketLogin(hostId: "A", serverId: "notes")
    login.begin()
    let cancelled = try receipt("current", error: "cancelled")
    #expect(login.receive(cancelled, from: "A") == nil)
    #expect(login.receive(try receipt("other"), from: "A") == nil)
    #expect(login.receive(try receipt("current"), from: "A") == nil)
    let result = try #require(login.started(.open(loginId: "current")))
    #expect(result == cancelled)
    #expect(!result.signedIn)
    #expect(login.receive(try receipt("current"), from: "A") == nil)
  }

  @Test func matchesComputerServerAndLoginInEitherOrder() throws {
    for early in [true, false] {
      let login = MarketLogin(hostId: "A", serverId: "notes")
      let start = ConnectStart.open(loginId: "current")
      let success = try receipt("current")
      login.begin()
      if !early { #expect(login.started(start) == nil) }
      #expect(login.receive(try receipt("current", error: "wrong host"), from: "B") == nil)
      #expect(login.receive(try receipt("current", server: "mail"), from: "A") == nil)
      #expect(login.receive(try receipt(nil), from: "A") == nil)
      #expect(login.receive(try receipt("old", error: "cancelled"), from: "A") == nil)
      let result = login.receive(success, from: "A")
      if early {
        #expect(result == nil)
        #expect(login.started(start) == success)
      } else {
        #expect(result == success)
      }
      #expect(success.signedIn)
    }
  }

  @Test func ignoresEventsBeforeTheRequestAndAfterTheFirstResult() throws {
    let login = MarketLogin(hostId: "A", serverId: "notes")
    let event = try receipt("same")
    #expect(login.receive(event, from: "A") == nil)
    login.begin()
    #expect(login.started(.open(loginId: "same")) == nil)
    let denied = try receipt("same", error: "denied")
    #expect(login.receive(denied, from: "A") == denied)
    #expect(!denied.signedIn)
    #expect(login.receive(event, from: "A") == nil)
  }

  @Test func cancelledAttemptCannotCompleteItsReplacement() throws {
    let first = MarketLogin(hostId: "A", serverId: "notes")
    first.begin()
    let old = try receipt("first")
    #expect(first.receive(old, from: "A") == nil)
    first.cancel()
    let next = MarketLogin(hostId: "A", serverId: "notes")
    next.begin()
    #expect(first.started(.open(loginId: "first")) == nil)
    #expect(next.receive(old, from: "A") == nil)
    #expect(next.started(.open(loginId: "next")) == nil)
    #expect(next.receive(old, from: "A") == nil)
    next.cancel()
    #expect(next.receive(try receipt("next"), from: "A") == nil)
  }

  @Test func earlyResultsAreBriefAndBounded() throws {
    let now = ContinuousClock.now
    let login = MarketLogin(hostId: "A", serverId: "notes")
    login.begin()
    #expect(login.receive(try receipt("early"), from: "A", at: now) == nil)
    #expect(login.started(.open(loginId: "early"), at: now + .seconds(30)) == nil)

    let recent = MarketLogin(hostId: "A", serverId: "notes")
    recent.begin()
    let current = try receipt("current")
    #expect(recent.receive(try receipt("old"), from: "A", at: now) == nil)
    #expect(recent.receive(current, from: "A", at: now + .seconds(14)) == nil)
    #expect(recent.started(.open(loginId: "current"), at: now + .seconds(16)) == current)

    let crowded = MarketLogin(hostId: "A", serverId: "notes")
    crowded.begin()
    for id in 0...8 {
      #expect(crowded.receive(try receipt(String(id)), from: "A", at: now) == nil)
    }
    #expect(crowded.started(.open(loginId: "0"), at: now) == nil)
  }

  @Test func legacyStartMatchesOnlyAnUnnumberedChange() throws {
    let reply: JSONValue = ["kind": "browser", "url": "https://example.invalid/"]
    let start: ConnectStart = try reply.decode()
    #expect(start.loginId.isEmpty)
    let legacy = try receipt(nil)
    for early in [true, false] {
      let login = MarketLogin(hostId: "A", serverId: "notes")
      login.begin()
      if !early { #expect(login.started(start) == nil) }
      #expect(login.receive(try receipt("old"), from: "A") == nil)
      if early {
        #expect(login.receive(legacy, from: "A") == nil)
        #expect(login.started(start) == legacy)
      } else {
        #expect(login.receive(legacy, from: "A") == legacy)
      }
    }
  }

  @Test func interruptedLegacySignInCannotConfirmARetry() throws {
    let legacy = try receipt(nil)
    for beforeReply in [true, false] {
      for early in [true, false] {
        let logins = MarketLogins(hostId: "A")
        let old = logins.makeAttempt(serverId: "notes")
        old.begin()
        if !beforeReply { #expect(old.started(.open(loginId: "")) == nil) }
        // Dismissing the sheet and expiring its timer both cancel the attempt.
        old.cancel()
        for _ in 0..<2 {
          let retry = logins.makeAttempt(serverId: "notes")
          retry.begin()
          if early { #expect(retry.receive(legacy, from: "A") == nil) }
          #expect(retry.started(.open(loginId: "")) == nil)
          #expect(retry.receive(legacy, from: "A") == nil)
          retry.cancel()
        }
        let numbered = logins.makeAttempt(serverId: "notes")
        numbered.begin()
        let current = try receipt("next")
        #expect(numbered.receive(current, from: "A") == nil)
        #expect(numbered.started(.open(loginId: "next")) == current)
      }
    }
  }

  @Test func legacyAmbiguityIsLocalToOneComputerAndServer() throws {
    let a = MarketLogins(hostId: "A")
    let interrupted = a.makeAttempt(serverId: "notes")
    interrupted.begin()
    _ = interrupted.started(.open(loginId: ""))
    interrupted.cancel()
    let mail = a.makeAttempt(serverId: "mail")
    let notes = MarketLogins(hostId: "B").makeAttempt(serverId: "notes")
    mail.begin()
    notes.begin()
    for login in [mail, notes] {
      let event = try receipt(nil, server: login.serverId)
      #expect(login.receive(event, from: login.hostId) == nil)
      #expect(login.started(.open(loginId: "")) == event)
    }
    let again = a.makeAttempt(serverId: "mail")
    again.begin()
    #expect(again.started(.open(loginId: "")) == nil)
    let event = try receipt(nil, server: "mail")
    #expect(again.receive(event, from: "A") == event)
  }

  private func server(_ id: String) -> MarketServer {
    MarketServer(
      id: id, name: id, title: id, source: "registry", version: "1",
      spec: McpSpec(json: ["type": "http", "url": "https://example.invalid/"]), agents: .all, on: true)
  }

  @Test func lateCancelRemovesOnlyItsOwnInstallation() async throws {
    let host = LoginHost()
    let client = HostClient(channel: host)
    let logins = MarketLogins(hostId: "A")
    let notes = server("notes")
    let mail = server("mail")
    let first = logins.makeAttempt(serverId: notes.id)
    _ = try await logins.prepare(first, on: client) { _ in notes }
    first.begin()
    _ = first.started(.open(loginId: "first"))
    first.cancel()
    let other = logins.makeAttempt(serverId: mail.id)
    _ = try await logins.prepare(other, on: client) { _ in mail }
    other.begin()
    // The cancel reply arrives after another server has started.
    _ = await logins.discard(first, on: client)
    let remaining = try await client.marketplace()
    #expect(remaining.mcp == [mail])
    let event = try receipt("other", server: mail.id)
    #expect(other.receive(event, from: "A") == nil)
    #expect(other.started(.open(loginId: "other")) == event)
    #expect(!other.fresh)
  }

  @Test func cancelDuringInstallationStillRemovesTheLateWrite() async throws {
    let host = LoginHost()
    let client = HostClient(channel: host)
    let logins = MarketLogins(hostId: "A")
    let notes = server("notes")
    let first = logins.makeAttempt(serverId: notes.id)
    let gate = EditGate()
    await host.pauseNextEdit(gate)
    let installation = Task {
      defer { gate.sent.continuation.finish() }
      return try await logins.prepare(first, on: client) { _ in notes }
    }
    try await gate.waitForEdit()
    first.cancel()
    let other = logins.makeAttempt(serverId: "mail")
    other.begin()
    // Enter discard on the main actor before releasing the pending installation.
    Task { @MainActor in gate.release() }
    _ = await logins.discard(first, on: client)
    _ = try await installation.value
    let saved = try await client.marketplace()
    #expect(saved.mcp.isEmpty)
  }

  @Test func cleanupPreservesExistingReplacedAndAdoptedServers() async throws {
    let notes = server("notes")
    for scenario in ["existing", "changed", "reinstalled", "adopted", "reset"] {
      let host = LoginHost()
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      if scenario == "existing" { await host.keep(notes) }
      let login = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(login, on: client) { _ in notes }
      login.cancel()
      var expected = notes
      switch scenario {
      case "changed":
        expected.on = false
        await host.keep(expected)
      case "reinstalled":
        logins.observe(MarketSettings())
        logins.observe(MarketSettings(mcp: [notes]))
      case "adopted":
        let next = logins.makeAttempt(serverId: notes.id)
        _ = try await logins.prepare(next, on: client) { _ in notes }
      case "reset": logins.reset()
      default: break
      }
      _ = await logins.discard(login, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == [expected])
    }
  }

  @Test func retryWaitsForRemovalAndInstallsAgain() async throws {
    let host = LoginHost()
    let client = HostClient(channel: host)
    let logins = MarketLogins(hostId: "A")
    let notes = server("notes")
    let first = logins.makeAttempt(serverId: notes.id)
    _ = try await logins.prepare(first, on: client) { _ in notes }
    first.begin()
    _ = first.started(.open(loginId: "failed"))
    _ = first.receive(try receipt("failed", error: "denied"), from: "A")
    let gate = EditGate()
    await host.pauseNextEdit(gate)
    let cleanup = Task {
      defer { gate.sent.continuation.finish() }
      return await logins.discard(first, on: client)
    }
    try await gate.waitForEdit()
    let retry = logins.makeAttempt(serverId: notes.id)
    // Start preparing the retry while the removal is still suspended.
    Task { @MainActor in gate.release() }
    _ = try await logins.prepare(retry, on: client) { _ in notes }
    _ = await cleanup.value
    let saved = try await client.marketplace()
    #expect(saved.mcp == [notes])
    #expect(retry.fresh)
  }
}

private struct EditGate: Sendable {
  let sent = AsyncStream<Bool>.makeStream()
  let resume = AsyncStream<Void>.makeStream()

  func waitForEdit() async throws {
    var iterator = sent.stream.makeAsyncIterator()
    let started = await iterator.next()
    try #require(started == true)
  }

  func release() { resume.continuation.finish() }
}

private actor LoginHost: HostChannel {
  private var settings = MarketSettings()
  private var nextEdit: EditGate?

  func keep(_ server: MarketServer) { settings.mcp = [server] }
  func pauseNextEdit(_ gate: EditGate) { nextEdit = gate }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "settings.update" {
      let edit = try #require(params["patch"]?["marketplace"]?["mcpEdit"])
      let put: [MarketServer] = try edit["put"]?.decode() ?? []
      let remove: [String] = try edit["remove"]?.decode() ?? []
      if let gate = nextEdit {
        nextEdit = nil
        gate.sent.continuation.yield(true)
        for await _ in gate.resume.stream { break }
      }
      settings.mcp = HostClient.applied(settings.mcp, put: put, remove: remove)
    } else {
      #expect(method == "settings.get")
    }
    return ["marketplace": try JSONValue(encoding: settings)]
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}
