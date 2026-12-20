import Foundation
import Synchronization

/// A single prepared viewer. This path never enters the ordinary relay race or its token fallback.
enum RDRelayDial {
  static let feature = "rd-relay-v1"

  static func open(
    hostId: String, grant: RDGrant, renew: @escaping @Sendable (RDGrant) async -> RDGrant?,
    valid: @escaping @Sendable (RDGrant) async -> Bool, changes: AsyncStream<Void>? = nil,
    now: @escaping @Sendable () -> Date = { Date() },
    get: @Sendable (String, String, String) async throws -> RelayPin.PinnedHTTPResponse = {
      try await RelayPin.get(origin: $0, path: $1, pin: $2, timeout: .seconds(5))
    },
    socket: @Sendable (URL, String) -> any RelaySocket = { NWRelaySocket(url: $0, pin: $1) },
    onClose: @escaping @Sendable (Int?) -> Void
  ) async throws -> any Transport {
    let node = grant.node
    guard Relay.isHostId(hostId), RelayRegions.isPin(node.pin),
      RelayRegions.origin(node.origin, pin: node.pin, main: Relay.main) == node.origin,
      let port = URLComponents(string: node.origin)?.port, (1024...65535).contains(port),
      let url = Relay.socketURL(node.origin, path: "/v1/rd/hosts/\(hostId)/connect"),
      grant.usable(at: now()), await valid(grant)
    else { throw TransportError.invalidAddress }
    try Task.checkCancellation()

    // The pinned GET is a single HTTP exchange. No redirect or cached announcement can authorize a socket.
    let reply = try await get(node.origin, Relay.infoPath, node.pin)
    guard reply.statusCode == 200,
      let info = try? JSONDecoder().decode(JSONValue.self, from: reply.body),
      let relay = info["relay"]?.stringValue, YuyuBrand.relayNames.contains(relay),
      info["protocol"] == 1, case .array? = info["regions"],
      case .array(let features)? = info["features"], features.contains(.string(feature))
    else { throw TransportError.closed }
    try Task.checkCancellation()

    let connection = RDRelayTransport(socket(url, node.pin), grant: grant, now: now, onClose: onClose)
    do {
      try await connection.join(grant: grant, renew: renew, valid: valid, changes: changes)
      try Task.checkCancellation()
      return connection
    } catch {
      connection.close()
      try Task.checkCancellation()
      throw error
    }
  }
}

extension RDGrant {
  fileprivate func usable(at now: Date) -> Bool {
    let credential = RelayToken.NodeToken(token: token, expiresAt: expiresAt)
    guard let bound = RDGrant(node: node, credential: credential, now: now) else { return false }
    return bound.account == account && bound.family == family && bound.expiresAt == expiresAt
  }
}

private final class RDRelayTransport: Transport {
  private struct State {
    var grant: RDGrant
    var joined = false
    var closed = false
    var tasks: [Task<Void, Never>] = []
  }

  private let socket: any RelaySocket
  private let now: @Sendable () -> Date
  private let onClose: @Sendable (Int?) -> Void
  private let state: Mutex<State>
  private var current: RDGrant? { state.withLock { $0.closed ? nil : $0.grant } }

  init(
    _ socket: any RelaySocket, grant: RDGrant, now: @escaping @Sendable () -> Date,
    onClose: @escaping @Sendable (Int?) -> Void
  ) {
    self.socket = socket
    self.now = now
    self.onClose = onClose
    state = Mutex(State(grant: grant))
  }

  deinit { close() }

  func join(
    grant: RDGrant, renew: @escaping @Sendable (RDGrant) async -> RDGrant?,
    valid: @escaping @Sendable (RDGrant) async -> Bool, changes: AsyncStream<Void>?
  ) async throws {
    if let changes {
      watch(
        Task { [weak self] in
          for await _ in changes {
            guard let current = self?.current, await valid(current) else { break }
          }
          if !Task.isCancelled { self?.end(code: nil) }
        })
    }

    // Enforce expiry even if the account request stalls, including while waiting for the host.
    watch(
      Task { [weak self, now] in
        while let grant = self?.current {
          let remaining = grant.expiresAt.timeIntervalSince(now())
          guard remaining > 0 else {
            self?.end(code: nil)
            return
          }
          guard (try? await Task.sleep(for: .seconds(remaining))) != nil else { return }
        }
      })

    try await withThrowingTaskGroup(of: Void.self) { group in
      group.addTask { [socket] in
        try await withTaskCancellationHandler {
          try Task.checkCancellation()
          try await socket.open()
          guard await valid(grant), grant.expiresAt > self.now(), self.current != nil else {
            throw TransportError.closed
          }
          try Task.checkCancellation()
          socket.send(.text(Relay.connectMessage(token: grant.token)))
          guard case .text(let message) = try await socket.receive(), Relay.isJoined(message) else {
            throw TransportError.closed
          }
        } onCancel: {
          // Unblock either socket waiter before the task group waits for its children.
          self.close()
        }
      }
      group.addTask {
        try await Task.sleep(for: .seconds(15))
        throw URLError(.timedOut)
      }
      defer { group.cancelAll() }
      _ = try await group.next()
    }
    guard await valid(grant), grant.expiresAt > now() else { throw TransportError.closed }
    try state.withLock { state in
      guard !state.closed else { throw TransportError.closed }
      state.joined = true
    }

    watch(
      Task { [weak self, now] in
        while let old = self?.current {
          let delay = old.expiresAt.timeIntervalSince(now()) - 60
          if delay > 0 {
            guard (try? await Task.sleep(for: .seconds(delay))) != nil else { return }
          }
          guard !Task.isCancelled, old.expiresAt > now(), await valid(old) else {
            self?.end(code: nil)
            return
          }
          guard let next = await renew(old) else {
            // A failed read cannot extend the grant. The expiry and revocation watches stay active.
            if await !valid(old) || old.expiresAt <= now() { self?.end(code: nil) }
            return
          }
          guard next.sameRoute(as: old), next.expiresAt > old.expiresAt,
            next.usable(at: now()),
            await valid(next), !Task.isCancelled,
            let message = try? JSONEncoder().encode(["type": "token", "token": next.token]),
            self?.replace(next, message: message) == true
          else {
            self?.end(code: nil)
            return
          }
        }
      })
  }

  private func watch(_ task: Task<Void, Never>) {
    let closed = state.withLock {
      if !$0.closed { $0.tasks.append(task) }
      return $0.closed
    }
    if closed { task.cancel() }
  }

  private func replace(_ next: RDGrant, message: Data) -> Bool {
    state.withLock {
      guard !$0.closed, $0.grant.expiresAt > now() else { return false }
      socket.send(.text(String(decoding: message, as: UTF8.self)))
      $0.grant = next
      return true
    }
  }

  func send(_ message: Data) throws {
    guard message.count <= maxNoiseMessage else { throw TransportError.tooLong }
    guard let grant = current, grant.expiresAt > now() else { throw TransportError.closed }
    socket.send(.data(message))
  }

  func receive() async throws -> Data {
    do {
      while true {
        let message = try await socket.receive()
        guard let grant = current, grant.expiresAt > now() else { throw TransportError.closed }
        switch message {
        case .text(let text):
          if Relay.isDrain(text) { throw TransportError.closed }
        case .data(let data):
          guard data.count <= maxNoiseMessage else { throw TransportError.tooLong }
          return data
        }
      }
    } catch {
      end(code: (error as? RelaySocketClosed)?.code)
      throw error
    }
  }

  func drained(below limit: Int) async { await socket.drained(below: limit) }
  func close() { end(code: nil, local: true) }

  private func end(code: Int?, local: Bool = false) {
    let result = state.withLock { state -> (Bool, [Task<Void, Never>])? in
      guard !state.closed else { return nil }
      state.closed = true
      defer { state.tasks.removeAll() }
      return (state.joined, state.tasks)
    }
    guard let (joined, tasks) = result else { return }
    tasks.forEach { $0.cancel() }
    if joined && !local { onClose(code) }
    socket.close()
  }
}
