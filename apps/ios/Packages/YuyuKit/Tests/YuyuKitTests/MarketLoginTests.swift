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

  @Test func deniedRetryLeavesTheSavedAccountConnected() throws {
    let attempt = MarketLogin(hostId: "A", serverId: "notes")
    attempt.begin()
    _ = attempt.started(.open(loginId: "retry"))
    let denied = try failure("retry", superseded: false)
    var account = MarketConnection.connected(account: "saved")
    if denied.updatesConnection { account = denied.connection }
    #expect(attempt.receive(denied, from: "A") == denied)
    #expect(account == .connected(account: "saved"))
    var snapshot = try receipt(nil)
    snapshot.connection = .connected(account: "saved")
    #expect(snapshot.updatesConnection)
    #expect(attempt.receive(snapshot, from: "A") == nil)
    snapshot.connection = .disconnected
    #expect(snapshot.updatesConnection)
  }

  @Test func supersededAttemptCannotClaimTheReplacement() throws {
    let attempt = MarketLogin(hostId: "A", serverId: "notes")
    attempt.begin()
    let stopped = try failure("first", superseded: true)
    #expect(attempt.receive(stopped, from: "A") == nil)
    #expect(attempt.receive(try receipt("other"), from: "A") == nil)
    #expect(attempt.started(.open(loginId: "first")) == stopped)
    #expect(!stopped.signedIn)
    #expect(!stopped.updatesConnection)
  }
}
