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

  private func failure(_ id: String, superseded: Bool) throws -> MarketConnectionChange {
    var connection: JSONObject = ["state": "error", "message": "Stopped"]
    if superseded { connection["superseded"] = true }
    let event: JSONValue = [
      "type": "market.connectionChanged", "serverId": "notes", "loginId": .string(id),
      "connection": .object(connection), "error": "Stopped",
    ]
    return try #require(MarketConnectionChange(event: event))
  }

  @Test func replacementEndsOnlyTheMatchingLoginAndKeepsItsServer() async throws {
    let notes = server("notes")
    for early in [true, false] {
      for replaced in [true, false] {
        let host = LoginHost()
        let client = HostClient(channel: host)
        let logins = MarketLogins(hostId: "A")
        let login = logins.makeAttempt(serverId: notes.id)
        _ = try await logins.prepare(login, on: client) { _ in notes }
        login.begin()
        let start = try await login.connect(on: client, openOnHost: false)
        let stale = try failure("previous", superseded: true)
        let event = try failure(start.loginId, superseded: replaced)
        if !early { #expect(login.started(start) == nil) }
        #expect(login.receive(stale, from: "A") == nil)
        #expect(login.receive(event, from: "other") == nil)
        #expect(login.fresh)
        let received = login.receive(event, from: "A")
        let result = early ? login.started(start) : received
        #expect(result == event)
        #expect(result?.signedIn == false)
        #expect(login.fresh == !replaced)
        #expect(!login.needsConfirmation)
        #expect(login.receive(try receipt(start.loginId), from: "A") == nil)
        #expect(!logins.acceptsUpdate(stale))
        login.cancel()
        _ = await logins.discard(login, on: client)
        let saved = try await client.marketplace()
        #expect(saved.mcp == (replaced ? [notes] : []))
        #expect(await host.rollbacks == (replaced ? 0 : 1))
        let retry = logins.makeAttempt(serverId: notes.id)
        #expect(!retry.fresh)
      }
    }
  }

  @Test func conflictBeforeLoginIDDoesNotRollBackTheInstallation() async throws {
    let notes = server("notes")
    for code in ["conflict", "unavailable"] {
      let host = LoginHost(startError: code)
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      let login = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(login, on: client) { _ in notes }
      login.begin()
      do {
        _ = try await login.connect(on: client, openOnHost: false)
        Issue.record("Expected a failed start")
      } catch let error as HostRequestError {
        #expect(error.code == code)
      }
      #expect(login.fresh == (code != "conflict"))
      login.cancel()
      #expect(login.started(.open(loginId: "late")) == nil)
      #expect(login.receive(try receipt("late"), from: "A") == nil)
      _ = await logins.discard(login, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == (code == "conflict" ? [notes] : []))
      #expect(await host.rollbacks == (code == "conflict" ? 0 : 1))
      let retry = logins.makeAttempt(serverId: notes.id)
      #expect(!retry.fresh)
    }
  }

  @Test func lateConflictCannotReleaseTheInstallationOfARetry() async throws {
    let notes = server("notes")
    let gate = RequestGate()
    let host = LoginHost(startError: "conflict", startGate: gate)
    let client = HostClient(channel: host)
    let logins = MarketLogins(hostId: "A")
    let first = logins.makeAttempt(serverId: notes.id)
    _ = try await logins.prepare(first, on: client) { _ in notes }
    first.begin()
    let pending = Task {
      defer { gate.sent.continuation.finish() }
      return try await first.connect(on: client, openOnHost: false)
    }
    try await gate.waitForRequest()
    let retry = logins.makeAttempt(serverId: notes.id)
    gate.release()
    do {
      _ = try await pending.value
      Issue.record("Expected a late conflict")
    } catch let error as HostRequestError {
      #expect(error.code == "conflict")
    }
    #expect(retry.fresh)
    #expect(logins.current(notes.id) === retry)
    _ = await logins.discard(first, on: client)
    #expect(await host.rollbacks == 0)
  }

  @Test func dismissalBeforeTheReplacementReceiptUsesTheInstallID() async throws {
    let notes = server("notes")
    for replaced in [false, true] {
      let host = LoginHost()
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      let login = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(login, on: client) { _ in notes }
      login.begin()
      let start = try await login.connect(on: client, openOnHost: false)
      _ = login.started(start)
      login.cancel()
      if replaced { await host.takeOver(notes.id) }
      try await client.cancelConnect(start.loginId)
      let removed = await logins.discard(login, on: client)
      #expect(removed == (replaced ? nil : notes))
      #expect(await host.rollbacks == 1)
      #expect(login.receive(try failure(start.loginId, superseded: replaced), from: "A") == nil)
      let saved = try await client.marketplace()
      #expect(saved.mcp == (replaced ? [notes] : []))
    }
  }

  @Test func hostWithoutInstallIDsCanSignInButCannotProveOwnership() async throws {
    let notes = server("notes")
    for success in [false, true] {
      let host = LoginHost(guarded: false)
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      let login = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(login, on: client) { _ in notes }
      login.begin()
      let start = try await login.connect(on: client, openOnHost: false)
      #expect(start.loginId.isEmpty)
      let event = try receipt(nil, error: success ? nil : "Stopped")
      #expect(login.receive(event, from: "A") == nil)
      #expect(login.started(start)?.signedIn == success)
      login.cancel()
      _ = await logins.discard(login, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == [notes])
      #expect(await host.rollbacks == 0)
    }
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

  @Test func numberedCancellationCanEchoAnotherSignIn() async throws {
    let other = try receipt("other")
    let echo = try receipt("current")
    for beforeStart in 0...2 {
      let host = LoginHost()
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      let notes = server("notes")
      let login = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(login, on: client) { _ in notes }
      await login.begin(on: client)
      let events = [other, echo]
      for event in events.prefix(beforeStart) { #expect(login.receive(event, from: "A") == nil) }
      #expect(login.started(.open(loginId: "current")) == nil)
      for event in events.dropFirst(beforeStart) { #expect(login.receive(event, from: "A") == nil) }
      #expect(login.needsConfirmation)
      await host.setConnection(other.connection)
      let result = await login.confirm(on: client)
      #expect(result == nil)
      #expect(login.needsConfirmation)
      login.cancel()
      _ = await logins.discard(login, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == [notes])
    }
  }

  @Test func anotherSignInKeepsTheInstallationEvenBeforeOurReceipt() async throws {
    for early in [true, false] {
      let host = LoginHost()
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      let notes = server("notes")
      let login = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(login, on: client) { _ in notes }
      login.begin()
      if !early { _ = login.started(.open(loginId: "current")) }
      #expect(login.receive(try receipt("other"), from: "A") == nil)
      if !early {
        let denied = try receipt("current", error: "denied")
        #expect(login.receive(denied, from: "A") == denied)
      }
      login.cancel()
      _ = await logins.discard(login, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == [notes])
    }
  }

  @Test func onlyAPrecedingSuccessForTheSameConnectionIsAmbiguous() throws {
    let current = try receipt("current")
    var different = try receipt("other")
    different.connection = .connected(account: "another")
    for early in [true, false] {
      let login = MarketLogin(hostId: "A", serverId: "notes")
      login.begin()
      if !early { _ = login.started(.open(loginId: "current")) }
      #expect(login.receive(different, from: "A") == nil)
      #expect(login.receive(try receipt("elsewhere"), from: "B") == nil)
      #expect(login.receive(try receipt("mail", server: "mail"), from: "A") == nil)
      let result = login.receive(current, from: "A")
      #expect(login.receive(try receipt("later"), from: "A") == nil)
      #expect((early ? login.started(.open(loginId: "current")) : result) == current)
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

  private func legacyRetry(on host: LoginHost) async throws -> (MarketLogins, MarketLogin) {
    let client = HostClient(channel: host)
    let logins = MarketLogins(hostId: "A")
    let notes = server("notes")
    let first = logins.makeAttempt(serverId: notes.id)
    _ = try await logins.prepare(first, on: client) { _ in notes }
    first.begin()
    _ = first.started(.open(loginId: ""))
    first.cancel()
    _ = await logins.discard(first, on: client)
    let retry = logins.makeAttempt(serverId: notes.id)
    _ = try await logins.prepare(retry, on: client) { _ in notes }
    await retry.begin(on: client)
    return (logins, retry)
  }

  @Test func legacyRetryConfirmsANewConnectionInEitherOrder() async throws {
    for early in [true, false] {
      let host = LoginHost()
      let client = HostClient(channel: host)
      let (logins, retry) = try await legacyRetry(on: host)
      let success = try receipt(nil)
      let start = ConnectStart.open(loginId: "")
      if !early { #expect(retry.started(start) == nil) }
      #expect(retry.receive(try receipt(nil, error: "old"), from: "A") == nil)
      #expect(retry.receive(success, from: "A") == nil)
      if early {
        #expect(!retry.needsConfirmation)
        #expect(retry.started(start) == nil)
      }
      #expect(retry.needsConfirmation)
      let stale = await retry.confirm(on: client)
      #expect(stale == nil)
      await host.setConnection(success.connection)
      let verified = await retry.confirm(on: client)
      #expect(verified == success)
      #expect(!retry.needsConfirmation)
      retry.cancel()
      _ = await logins.discard(retry, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == [server("notes")])
    }
  }

  @Test func ambiguousSuccessCannotConfirmOrRemoveAnInstallation() async throws {
    let success = try receipt(nil)
    for scenario in ["unchanged", "no baseline", "unavailable", "different account", "disconnected"] {
      let host = LoginHost()
      let client = HostClient(channel: host)
      if scenario == "unchanged" { await host.setConnection(success.connection) }
      if scenario == "no baseline" { await host.setConnection(nil) }
      let (logins, retry) = try await legacyRetry(on: host)
      _ = retry.started(.open(loginId: ""))
      _ = retry.receive(success, from: "A")
      switch scenario {
      case "no baseline": await host.setConnection(success.connection)
      case "unavailable": await host.setConnection(nil)
      case "different account": await host.setConnection(.connected(account: "other"))
      default: break
      }
      let result = await retry.confirm(on: client)
      #expect(result == nil)
      #expect(retry.needsConfirmation)
      retry.cancel()
      _ = await logins.discard(retry, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == [server("notes")])
    }
  }

  @Test func dismissalWhileWaitingForALegacyStartPreservesPossibleSuccess() async throws {
    let host = LoginHost()
    let client = HostClient(channel: host)
    let (logins, retry) = try await legacyRetry(on: host)
    _ = retry.receive(try receipt(nil), from: "A")
    retry.cancel()
    _ = await logins.discard(retry, on: client)
    let saved = try await client.marketplace()
    #expect(saved.mcp == [server("notes")])
    #expect(retry.started(.open(loginId: "")) == nil)
  }

  @Test func confirmationCannotFinishAReplacement() async throws {
    let host = LoginHost()
    let client = HostClient(channel: host)
    let (logins, retry) = try await legacyRetry(on: host)
    _ = retry.started(.open(loginId: ""))
    let success = try receipt(nil)
    _ = retry.receive(success, from: "A")
    await host.setConnection(success.connection)
    let gate = RequestGate()
    await host.pauseNextRead(gate)
    let check = Task {
      defer { gate.sent.continuation.finish() }
      return await retry.confirm(on: client)
    }
    try await gate.waitForRequest()
    let next = logins.makeAttempt(serverId: "notes")
    gate.release()
    let result = await check.value
    #expect(result == nil)
    #expect(logins.current("notes") === next)
    #expect(!retry.needsConfirmation)
  }

  @Test func lateDenialCannotDisconnectASuccessfulRetry() throws {
    let logins = MarketLogins(hostId: "A")
    let first = logins.makeAttempt(serverId: "notes")
    first.begin()
    _ = first.started(.open(loginId: "first"))
    first.cancel()
    let retry = logins.makeAttempt(serverId: "notes")
    retry.begin()
    _ = retry.started(.open(loginId: "second"))
    let success = try receipt("second")
    #expect(retry.receive(success, from: "A") == success)
    retry.cancel()
    var failure = try receipt("first", error: "denied")
    failure.connection = .disconnected
    #expect(!logins.acceptsUpdate(failure))
    failure.loginId = nil
    #expect(!logins.acceptsUpdate(failure))
    failure.error = nil
    #expect(logins.acceptsUpdate(failure))
    #expect(logins.acceptsUpdate(try receipt("other", server: "mail", error: "denied")))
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
    let gate = RequestGate()
    await host.pauseNextEdit(gate)
    let installation = Task {
      defer { gate.sent.continuation.finish() }
      return try await logins.prepare(first, on: client) { _ in notes }
    }
    try await gate.waitForRequest()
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

  @Test(arguments: [true, false])
  func retryDuringCleanupReadOwnsTheTemporaryServer(legacy: Bool) async throws {
    let notes = server("notes")
    let firstId = legacy ? "" : "first"
    let retryId = legacy ? "" : "second"
    for outcome in ["dismiss", "denied", "timeout", "success"] {
      let host = LoginHost()
      let client = HostClient(channel: host)
      let logins = MarketLogins(hostId: "A")
      let first = logins.makeAttempt(serverId: notes.id)
      _ = try await logins.prepare(first, on: client) { _ in notes }
      first.begin()
      _ = first.started(.open(loginId: firstId))
      _ = first.receive(try receipt(legacy ? nil : firstId, error: "denied"), from: "A")
      let gate = RequestGate()
      await host.pauseNextRead(gate)
      let cleanup = Task {
        defer { gate.sent.continuation.finish() }
        return await logins.discard(first, on: client)
      }
      try await gate.waitForRequest()
      let retry = logins.makeAttempt(serverId: notes.id)
      if outcome == "dismiss" { retry.cancel() }
      gate.release()
      _ = await cleanup.value
      _ = try await logins.prepare(retry, on: client) { _ in notes }
      #expect(retry.fresh)
      if outcome != "dismiss" {
        retry.begin()
        _ = retry.started(.open(loginId: retryId))
        if outcome != "timeout" {
          let event = try receipt(legacy ? nil : retryId, error: outcome == "success" ? nil : "denied")
          #expect(retry.receive(event, from: "A") == event)
        }
      }
      retry.cancel()
      _ = await logins.discard(retry, on: client)
      let saved = try await client.marketplace()
      #expect(saved.mcp == (outcome == "success" ? [notes] : []), "Retry ended in \(outcome)")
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
    let gate = RequestGate()
    await host.pauseNextEdit(gate)
    let cleanup = Task {
      defer { gate.sent.continuation.finish() }
      return await logins.discard(first, on: client)
    }
    try await gate.waitForRequest()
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

private struct RequestGate: Sendable {
  let sent = AsyncStream<Bool>.makeStream()
  let resume = AsyncStream<Void>.makeStream()

  func waitForRequest() async throws {
    var iterator = sent.stream.makeAsyncIterator()
    let started = await iterator.next()
    try #require(started == true)
  }

  func release() { resume.continuation.finish() }

  func pause() async {
    sent.continuation.yield(true)
    for await _ in resume.stream { break }
  }
}

private actor LoginHost: HostChannel {
  private let guarded: Bool
  private let startError: String?
  private let startGate: RequestGate?
  private var installs: [String: String] = [:]
  private(set) var rollbacks = 0
  private var settings = MarketSettings()
  private var connection: MarketConnection? = .disconnected
  private var nextEdit: RequestGate?
  private var nextRead: RequestGate?

  init(guarded: Bool = true, startError: String? = nil, startGate: RequestGate? = nil) {
    self.guarded = guarded
    self.startError = startError
    self.startGate = startGate
  }

  func takeOver(_ serverId: String) { installs[serverId] = nil }

  func keep(_ server: MarketServer) { settings.mcp = [server] }
  func setConnection(_ value: MarketConnection?) { connection = value }
  func pauseNextEdit(_ gate: RequestGate) { nextEdit = gate }
  func pauseNextRead(_ gate: RequestGate) { nextRead = gate }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "market.connect" {
      #expect(params["serverId"]?.stringValue == "notes")
      #expect(params["installId"]?.stringValue == installs["notes"])
      await startGate?.pause()
      if let startError { throw HostRequestError(code: startError, message: "Stopped") }
      if !guarded { return ["kind": "open"] }
      return ["kind": "open", "loginId": "current"]
    }
    if method == "market.cancelConnect" {
      if let id = params["loginId"]?.stringValue {
        #expect(id == "current")
        #expect(params["installId"] == nil)
      } else {
        rollbacks += 1
        let id = try #require(params["installId"]?.stringValue)
        let server = try #require(params["serverId"]?.stringValue)
        if let gate = nextEdit {
          nextEdit = nil
          await gate.pause()
        }
        if id == installs[server] {
          installs[server] = nil
          settings.mcp.removeAll { $0.id == server }
        }
      }
      return .null
    }
    if method == "settings.update" {
      let edit = try #require(params["patch"]?["marketplace"]?["mcpEdit"])
      let put: [MarketServer] = try edit["put"]?.decode() ?? []
      let remove: [String] = try edit["remove"]?.decode() ?? []
      if let id = edit["installId"]?.stringValue {
        guard guarded else { throw HostRequestError(code: "invalid_params", message: "Unsupported field") }
        #expect(id.count == 36 && id == id.lowercased())
        let server = try #require(put.first)
        installs[server.id] = id
      } else if guarded {
        Issue.record("Unexpected unguarded settings edit")
      }
      #expect(remove.isEmpty)
      if let gate = nextEdit {
        nextEdit = nil
        await gate.pause()
      }
      settings.mcp = HostClient.applied(settings.mcp, put: put, remove: remove)
    } else {
      if let gate = nextRead {
        nextRead = nil
        await gate.pause()
      }
      if method == "market.connections" {
        guard let connection else { throw CancellationError() }
        return try JSONValue(encoding: ["notes": connection])
      }
      #expect(method == "settings.get")
    }
    return ["marketplace": try JSONValue(encoding: settings)]
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}
