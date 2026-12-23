import Foundation
import Network
import Synchronization
import Testing

@testable import YuyuKit

private let rdHost = Relay.hostId(publicKey: Data(repeating: 7, count: 32))
private let rdInfo = RelayPin.PinnedHTTPResponse(
  statusCode: 200,
  body: Data(#"{"relay":"yuyu","protocol":1,"regions":[],"features":["relay-tokens","rd-relay-v1"]}"#.utf8))

private struct DeviceGrantFixture: Decodable {
  let regionId: String
  let token: String
  let ordinary: String
  let now: Int
  let a: String
  let f: String

  static func load() throws -> Self { try JSONDecoder().decode(Self.self, from: resource("rd")) }

  var date: Date { Date(timeIntervalSince1970: Double(now) / 1000) }
  var node: RDNode {
    RDNode(
      id: regionId, name: "Sample", origin: "https://192.0.2.4:35443", pin: Data(repeating: 1, count: 32).base64URL,
      generation: 7, maxStreams: 3)
  }

  func grant(_ token: String? = nil) -> RDGrant {
    RDGrant(node: node, token: token ?? self.token, expiresAt: date.addingTimeInterval(3600), account: a, family: f)
  }

  func renewed(family: String? = nil) throws -> RDGrant {
    let issued = now + 3_570_000
    let next = family ?? f
    let body: JSONValue = [
      "k": "k1", "n": .string(regionId), "a": .string(a), "f": .string(next),
      "i": .int(issued), "e": .int(issued + 3_600_000), "rd": 7,
    ]
    let payload = try JSONEncoder().encode(body).base64URL
    let credential = "kr2.\(payload).\(Data(repeating: 1, count: 64).base64URL)"
    return RDGrant(node: node, token: credential, expiresAt: date.addingTimeInterval(7170), account: a, family: next)
  }
}

private final class PendingDesktopSocket: RelaySocket {
  let duringOpen: Bool
  private let waiter = Mutex<CheckedContinuation<Void, Never>?>(nil)
  var waiting: Bool { waiter.withLock { $0 != nil } }

  init(duringOpen: Bool) { self.duringOpen = duringOpen }

  func open() async throws {
    if duringOpen { try await pending() }
  }

  func receive() async throws -> RelaySocketMessage {
    try await pending()
    throw RelaySocketClosed(code: nil)
  }

  private func pending() async throws {
    await withCheckedContinuation { completion in waiter.withLock { $0 = completion } }
    throw RelaySocketClosed(code: nil)
  }

  func send(_ message: RelaySocketMessage) {}
  func drained(below limit: Int) async {}
  func close() {
    waiter.withLock { waiter in
      defer { waiter = nil }
      return waiter
    }?.resume()
  }
}

private final class DesktopSocket: RelaySocket {
  let sent = Mutex<[RelaySocketMessage]>([])
  let closed = Mutex(false)
  let messages = AsyncThrowingStream<RelaySocketMessage, any Error>.makeStream()

  init(refusal: Int? = nil) {
    if let refusal {
      messages.continuation.finish(throwing: RelaySocketClosed(code: refusal))
    } else {
      messages.continuation.yield(.text(#"{"type":"joined"}"#))
    }
  }

  func open() async throws {}
  func send(_ message: RelaySocketMessage) { sent.withLock { $0.append(message) } }
  func receive() async throws -> RelaySocketMessage {
    var iterator = messages.stream.makeAsyncIterator()
    guard let value = try await iterator.next() else { throw RelaySocketClosed(code: nil) }
    return value
  }
  func drained(below limit: Int) async {}
  func close() {
    closed.withLock { $0 = true }
    messages.continuation.finish()
  }
}

@Suite struct RDRelayDialTests {
  @Test func cancellationClosesAStalledSocketBeforeWaitingForTheDial() async throws {
    let vector = try DeviceGrantFixture.load()
    for opening in [true, false] {
      let socket = PendingDesktopSocket(duringOpen: opening)
      let attempt = Task {
        try await RDRelayDial.open(
          hostId: rdHost, grant: vector.grant(), renew: { _ in nil }, valid: { _ in true }, now: { vector.date },
          get: { _, _, _ in rdInfo }, socket: { _, _ in socket }, onClose: { _ in })
      }
      try await waitFor { socket.waiting }
      attempt.cancel()
      try await waitFor { !socket.waiting }
      socket.close()
      await #expect(throws: CancellationError.self) { try await attempt.value }
    }
  }

  @Test func usesOnlyAPinnedDedicatedRouteAndPreservesCapacityCodes() async throws {
    let vector = try DeviceGrantFixture.load()
    for code in [4430, 4431, 4429, 4401, 4403] {
      let socket = DesktopSocket(refusal: code)
      let checked = Mutex(false)
      do {
        let transport = try await RDRelayDial.open(
          hostId: rdHost, grant: vector.grant(), renew: { _ in nil }, valid: { _ in true }, now: { vector.date },
          get: { origin, path, pin in
            #expect(origin == vector.node.origin && path == "/v1" && pin == vector.node.pin)
            checked.withLock { $0 = true }
            return rdInfo
          },
          socket: { url, pin in
            #expect(checked.withLock { $0 })
            #expect(url.absoluteString == "wss://192.0.2.4:35443/v1/rd/hosts/\(rdHost)/connect")
            #expect(pin == vector.node.pin)
            return socket
          },
          onClose: { _ in Issue.record("Refusal was reported twice") })
        transport.close()
        Issue.record("Unexpected join")
      } catch let error as RelaySocketClosed {
        #expect(error.code == code)
      }
      #expect(socket.closed.withLock { $0 })
      #expect(socket.sent.withLock { $0 } == [.text(Relay.connectMessage(token: vector.token))])
    }
  }

  @Test func sendsNothingOnMissingCapabilityRedirectOrInvalidCredential() async throws {
    let vector = try DeviceGrantFixture.load()
    let redirect = RelayPin.PinnedHTTPResponse(
      statusCode: 302, headers: ["location": "https://example.org"], body: rdInfo.body)
    let old = RelayPin.PinnedHTTPResponse(
      statusCode: 200, body: Data(#"{"relay":"yuyu","protocol":1,"regions":[],"features":["relay-tokens"]}"#.utf8))
    for (grant, info) in [
      (vector.grant(), redirect), (vector.grant(), old), (vector.grant(vector.ordinary), rdInfo),
      (vector.grant("kr1.synthetic"), rdInfo),
    ] {
      let transport = try? await RDRelayDial.open(
        hostId: rdHost, grant: grant, renew: { _ in nil }, valid: { _ in true }, now: { vector.date },
        get: { _, _, _ in info },
        socket: { _, _ in
          Issue.record("An unauthorized socket was opened")
          return DesktopSocket()
        },
        onClose: { _ in })
      #expect(transport == nil)
      transport?.close()
    }
  }

  @Test func onlyRenewsTheOriginalLoginThenSurfacesInStreamRefusal() async throws {
    let vector = try DeviceGrantFixture.load()
    let next = try vector.renewed()
    let socket = DesktopSocket()
    let closed = Mutex<[Int?]>([])
    let transport = try await RDRelayDial.open(
      hostId: rdHost, grant: vector.grant(),
      renew: { old in
        #expect(old.token == vector.token)
        return next
      }, valid: { _ in true },
      now: { vector.date.addingTimeInterval(3570) }, get: { _, _, _ in rdInfo }, socket: { _, _ in socket },
      onClose: { code in closed.withLock { $0.append(code) } })
    defer { transport.close() }
    try await waitFor { socket.sent.withLock { $0.count == 2 } }
    guard case .text(let text) = socket.sent.withLock({ $0.last }) else {
      Issue.record("No renewal")
      return
    }
    let renewal = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    #expect(renewal == ["type": "token", "token": .string(next.token)])
    socket.messages.continuation.finish(throwing: RelaySocketClosed(code: 4430))
    await #expect(throws: RelaySocketClosed(code: 4430)) { try await transport.receive() }
    #expect(closed.withLock { $0 } == [4430])
  }

  @Test func failedRefreshKeepsOnlyAStillValidSocketUntilItsDeadline() async throws {
    let vector = try DeviceGrantFixture.load()
    let socket = DesktopSocket()
    let clock = TestClock()
    clock.set(vector.date.addingTimeInterval(3570))
    let refresh = Mutex(false)
    let checked = Mutex(false)
    let updates = AsyncStream<Void>.makeStream()
    let transport = try await RDRelayDial.open(
      hostId: rdHost, grant: vector.grant(),
      renew: { _ in
        refresh.withLock { $0 = true }
        return nil
      },
      valid: { grant in
        if refresh.withLock({ $0 }) { checked.withLock { $0 = true } }
        return grant.expiresAt > clock.now
      }, changes: updates.stream, now: { clock.now },
      get: { _, _, _ in rdInfo }, socket: { _, _ in socket }, onClose: { _ in })
    defer { transport.close() }
    try await waitFor { checked.withLock { $0 } || socket.closed.withLock { $0 } }
    #expect(!socket.closed.withLock { $0 })
    #expect(socket.sent.withLock { $0.count } == 1)
    try transport.send(Data([0]))
    clock.set(vector.grant().expiresAt)
    #expect(throws: TransportError.closed) { try transport.send(Data()) }
    updates.continuation.yield()
    try await waitFor { socket.closed.withLock { $0 } }
  }

  @Test func stopsOnLostPolicyOrRejectedRenewal() async throws {
    let vector = try DeviceGrantFixture.load()
    let other = try vector.renewed(family: String(repeating: "0", count: 32))
    // Only one that ran out may be followed by another without somebody asking for it.
    let endings: [(change: String, code: Int?)] = [
      ("policy", RDRelayDial.withdrawn), ("family", RDRelayDial.withdrawn), ("missing", RDRelayDial.withdrawn),
      ("expired", nil), ("asleep", nil),
    ]
    // A renewal is due a minute before the grant runs out.
    let ages: [String: TimeInterval] = ["policy": 0, "asleep": 3539.8]
    for (change, code) in endings {
      let socket = DesktopSocket()
      let closed = Mutex<[Int?]>([])
      let policy = Mutex(true)
      let updates = AsyncStream<Void>.makeStream()
      let clock = TestClock()
      clock.set(vector.date.addingTimeInterval(ages[change] ?? 3570))
      let next = try vector.renewed()
      let transport = try await RDRelayDial.open(
        hostId: rdHost, grant: vector.grant(),
        renew: { _ in
          if change == "missing" { policy.withLock { $0 = false } }
          if code == nil {
            clock.set(vector.grant().expiresAt)
            return next
          }
          return change == "family" ? other : nil
        },
        valid: { _ in policy.withLock { $0 } }, changes: updates.stream,
        now: { clock.now }, get: { _, _, _ in rdInfo }, socket: { _, _ in socket },
        onClose: { code in closed.withLock { $0.append(code) } })
      defer { transport.close() }
      if change == "policy" {
        policy.withLock { $0 = false }
        updates.continuation.yield()
      }
      if change == "asleep" { clock.set(vector.grant().expiresAt) }
      try await waitFor { socket.closed.withLock { $0 } }
      #expect(socket.sent.withLock { $0.count } == 1)
      #expect(throws: TransportError.closed) { try transport.send(Data()) }
      try await waitFor { closed.withLock { !$0.isEmpty } }
      #expect(closed.withLock { $0 } == [code], "\(change)")
    }
  }

  /// A line may bring the end of the picture and the node's reason all at once, while the phone is
  /// still at an earlier part, and the connection takes no input from then on.
  @Test(arguments: FakeNode.goneCodes) func readsTheNodesReasonAfterTheRest(_ code: Int) async throws {
    let node = try LoopbackNode(parts: 20, code: code)
    defer { node.stop() }
    let socket = try await node.socket()
    #expect(try await socket.receive() == .text("0"))
    for _ in 0..<20 {
      socket.send(.text("input"))
      try await Task.sleep(for: .milliseconds(5))
    }
    for part in 1..<20 { #expect(try await socket.receive() == .text("\(part)")) }
    await #expect(throws: RelaySocketClosed(code: code)) { try await socket.receive() }
  }

  @Test func readsNothingMoreOnceItClosedItsSocket() async throws {
    let node = try LoopbackNode(parts: 200)
    defer { node.stop() }
    let socket = try await node.socket()
    for part in 0..<180 { #expect(try await socket.receive() == .text("\(part)")) }
    try await Task.sleep(for: .milliseconds(50))
    socket.close()
    await #expect(throws: RelaySocketClosed(code: nil)) { try await socket.receive() }
  }

  @Test(arguments: ["node", "line", "phone", "reader"])
  func tellsAWaitingReaderOfTheEnd(by who: String) async throws {
    let node = try LoopbackNode(parts: 1)
    defer { node.stop() }
    let socket = try await node.socket()
    #expect(try await socket.receive() == .text("0"))
    let reading = Task { try await socket.receive() }
    try await Task.sleep(for: .milliseconds(50))
    switch who {
    case "node": node.close(4404)
    case "line": node.stop()
    case "phone": socket.close()
    default: reading.cancel()
    }
    await #expect(throws: RelaySocketClosed(code: who == "node" ? 4404 : nil)) { try await reading.value }
  }
}

/// A node on loopback, without TLS. A viewer that says something gets its parts all at once, each
/// after a ping, and the `code` it closes with if there is one.
private final class LoopbackNode: Sendable {
  private let listener: NWListener
  private let viewers = Mutex<[NWConnection]>([])

  init(parts: Int, code: Int? = nil) throws {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    parameters.defaultProtocolStack.applicationProtocols.insert(NWProtocolWebSocket.Options(), at: 0)
    listener = try NWListener(using: parameters)
    listener.newConnectionHandler = { [weak self] viewer in
      self?.viewers.withLock { $0.append(viewer) }
      viewer.receiveMessage { _, _, _, _ in
        for part in 0..<parts {
          Self.say(.ping, to: viewer)
          Self.say(.text, "\(part)", to: viewer)
        }
        if let code { self?.close(code) }
      }
      viewer.start(queue: DispatchQueue(label: "test.node"))
    }
  }

  /// A viewer's open socket, that said something.
  func socket() async throws -> NWRelaySocket {
    let ports = AsyncStream<UInt16>.makeStream()
    listener.stateUpdateHandler = { [weak listener] state in
      if case .ready = state, let port = listener?.port { ports.continuation.yield(port.rawValue) }
    }
    listener.start(queue: DispatchQueue(label: "test.node"))
    var ready = ports.stream.makeAsyncIterator()
    let port = try #require(await ready.next())
    let socket = NWRelaySocket(url: try #require(URL(string: "ws://127.0.0.1:\(port)"))) { _ in nil }
    try await socket.open()
    socket.send(.text("hello"))
    return socket
  }

  func close(_ code: Int) {
    for viewer in viewers.withLock({ $0 }) { Self.say(.close, code: code, to: viewer) }
  }

  func stop() {
    listener.cancel()
    for viewer in viewers.withLock({ $0 }) { viewer.forceCancel() }
  }

  private static func say(
    _ opcode: NWProtocolWebSocket.Opcode, _ text: String = "", code: Int? = nil, to viewer: NWConnection
  ) {
    let metadata = NWProtocolWebSocket.Metadata(opcode: opcode)
    if let code { metadata.closeCode = code == 1000 ? .protocolCode(.normalClosure) : .privateCode(UInt16(code)) }
    let context = NWConnection.ContentContext(identifier: "test", metadata: [metadata])
    viewer.send(content: Data(text.utf8), contentContext: context, completion: .idempotent)
  }
}
