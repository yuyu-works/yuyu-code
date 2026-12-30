import Foundation
import Synchronization

/// Shared by the control, pairing and data dials made with the same company account.
final class CompanyRelaySockets: Sendable {
  private struct Entry: Sendable {
    weak var socket: CompanyRelaySocket?
  }
  private let sockets = Mutex<[ObjectIdentifier: Entry]>([:])

  func register(_ socket: CompanyRelaySocket) {
    sockets.withLock { $0[ObjectIdentifier(socket)] = Entry(socket: socket) }
  }

  func remove(_ socket: CompanyRelaySocket) {
    sockets.withLock { $0[ObjectIdentifier(socket)] = nil }
  }

  func recheck() {
    // Both policy reads and socket closure can enter other locks.
    let live = sockets.withLock { $0.values.compactMap(\.socket) }
    for socket in live { socket.recheck() }
  }
}

/// Keep one registration across joined, the handshake, welcome and the final handoff.
/// Restoring an address permits another dial, never the one that was withdrawn.
final class CompanyRelaySocket: RelaySocket {
  private enum State { case active, withdrawn, closed }
  private let state = Mutex(State.active)
  private let registry: CompanyRelaySockets
  private let permitted: @Sendable () -> Bool
  let socket: any RelaySocket

  init(_ socket: any RelaySocket, registry: CompanyRelaySockets, permitted: @escaping @Sendable () -> Bool) {
    self.socket = socket
    self.registry = registry
    self.permitted = permitted
    registry.register(self)
  }

  deinit { registry.remove(self) }

  var withdrawn: Bool { state.withLock { $0 == .withdrawn } }
  private var active: Bool { state.withLock { $0 == .active } }

  @discardableResult
  func recheck() -> Bool {
    guard active else { return false }
    if !permitted() { finish(.withdrawn) }
    return active
  }

  func open() async throws {
    guard recheck() else { throw TransportError.closed }
    try await socket.open()
    guard recheck() else { throw TransportError.closed }
  }

  func send(_ message: RelaySocketMessage) {
    if active { socket.send(message) }
  }

  func receive() async throws -> RelaySocketMessage {
    guard active else { throw TransportError.closed }
    let message = try await socket.receive()
    guard active else { throw TransportError.closed }
    return message
  }

  func drained(below limit: Int) async { await socket.drained(below: limit) }
  func close() { finish(.closed) }

  private func finish(_ end: State) {
    let closing = state.withLock { state in
      guard state == .active else { return false }
      state = end
      return true
    }
    if closing {
      registry.remove(self)
      socket.close()
    }
  }
}

extension Transport {
  var relayWithdrawn: Bool {
    if let relay = self as? RelayTransport { return relay.withdrawn }
    return (self as? HandoffTransport)?.relay?.withdrawn == true
  }
}
