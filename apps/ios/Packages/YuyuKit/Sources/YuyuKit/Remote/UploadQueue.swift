import Foundation
import Synchronization

/// Plain pongs have no ID. Keep their owners on the transport as it passes to
/// the standby and back, including probes still in flight during a welcome.
final class ConnectionPings: Sendable {
  enum Probe: Sendable, Equatable {
    case session(Int, path: Bool, pace: Int?)
    case standby
  }

  private let pending = Mutex<[Probe]>([])

  func sent(_ probe: Probe) {
    pending.withLock { $0.append(probe) }
  }

  @discardableResult func take(_ pong: JSONValue) -> Probe? {
    guard !PathTrial.isPadded(pong) else { return nil }
    return pending.withLock { $0.isEmpty ? nil : $0.removeFirst() }
  }
}

struct UploadClock: Sendable {
  private static let start = ContinuousClock.now
  var now: @Sendable () -> Double = {
    let start = UploadClock.start
    return (ContinuousClock.now - start) / .milliseconds(1)
  }
  var sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
}

/// Owned by RemoteChannel. Reserve the streams of a request together, before
/// assigning IDs, so that opens go out in order even when admission is delayed.
struct UploadQueue {
  static func route(origin: String, main: String, endpoint: RelayEndpoint?) -> DataLaneRouteKind {
    if endpoint?.sendsToken == false { return .ownRelay }
    if origin == (Relay.origin(of: main) ?? main) { return .mainRelay }
    return endpoint?.group == .official ? .officialRelay : .communityRelay
  }

  private struct Active {
    let count: Int
    var writer: Task<Void, Never>?
    var reply: Task<Void, Never>?
  }

  let clock: UploadClock
  let probes: ConnectionPings
  private var waiting: [(id: Int, count: Int)] = []
  private var active: [Int: Active] = [:]
  private var used = 0
  var pace: RelayPace?
  var idle = true
  var occupied = false
  var turns: [CheckedContinuation<Void, Never>] = []

  init(
    route: DataLaneRouteKind = .direct, version: Int = 1, clock: UploadClock = UploadClock(),
    probes: ConnectionPings = ConnectionPings()
  ) {
    self.clock = clock
    self.probes = probes
    if version >= keepaliveVersion && (route == .communityRelay || route == .ownRelay) {
      pace = RelayPace()
    }
  }

  var pacing: Bool { pace != nil && active.values.contains { $0.reply == nil } }

  mutating func pinged(on connection: Int, path: Bool) {
    // The pace records the probes it asks for itself before counting the piece.
    var owner: Int?
    if let pace, !idle || pace.active(at: clock.now()) {
      owner = pace.generation
      if path { self.pace?.pinged(at: clock.now()) }
    }
    probes.sent(.session(connection, path: path, pace: owner))
  }

  mutating func answered(_ value: JSONValue, on connection: Int) -> Bool {
    guard case .session(connection, let path, let owner) = probes.take(value) else { return false }
    if let owner, pace?.generation == owner { pace?.answered(at: clock.now()) }
    return path
  }

  mutating func enqueue(_ id: Int, count: Int) {
    waiting.append((id, count))
  }

  mutating func admit() -> Int? {
    // The host accepts eight. Leave room for other connections of this device.
    guard let job = waiting.first, used == 0 || used + job.count <= 6 else { return nil }
    waiting.removeFirst()
    used += job.count
    active[job.id] = Active(count: job.count)
    return job.id
  }

  mutating func writing(_ id: Int, task: Task<Void, Never>) {
    active[id]?.writer = task
  }

  mutating func posted(_ id: Int, timer: Task<Void, Never>) {
    active[id]?.writer = nil
    active[id]?.reply = timer
    if !pacing { idle = true }
  }

  @discardableResult mutating func release(_ id: Int) -> Bool {
    guard let job = active.removeValue(forKey: id) else {
      guard let i = waiting.firstIndex(where: { $0.id == id }) else { return false }
      waiting.remove(at: i)
      return true
    }
    used -= job.count
    job.writer?.cancel()
    job.reply?.cancel()
    if !pacing { idle = true }
    return true
  }

  mutating func close() {
    for job in active.values {
      job.writer?.cancel()
      job.reply?.cancel()
    }
    for waiter in turns { waiter.resume() }
    self = UploadQueue()
  }
}

extension RemoteChannel {
  /// Only one turn sleeps at a time. Other requests, including heartbeats, stay
  /// free to use the actor while a writer waits.
  func waitForUploadTurn(on connection: Int) async -> Bool {
    if uploadQueue.occupied {
      await withCheckedContinuation { uploadQueue.turns.append($0) }
    } else {
      uploadQueue.occupied = true
    }
    guard isOn(connection) else { return false }
    defer {
      if isOn(connection) {
        if uploadQueue.turns.isEmpty {
          uploadQueue.occupied = false
        } else {
          uploadQueue.turns.removeFirst().resume()
        }
      }
    }
    guard !Task.isCancelled else { return false }
    let clock = uploadQueue.clock
    let idle = uploadQueue.idle
    uploadQueue.pace?.begin(at: clock.now(), afterIdle: idle)
    uploadQueue.idle = false
    var wokeLate = false
    while isOn(connection), !Task.isCancelled {
      let now = clock.now()
      guard let ms = uploadQueue.pace?.wait(at: now, wokeLate: wokeLate) else { return true }
      do { try await clock.sleep(.milliseconds(ms)) } catch { return false }
      wokeLate = clock.now() - now - Double(ms) > 30
    }
    return false
  }
}
