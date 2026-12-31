import Synchronization

/// Shared by the track, the event consumer and the decoder. Only this table owns queued payloads,
/// so revoking a track also releases data still waiting in either of the downstream queues.
final class RDMediaDecodeQueue: Sendable {
  private struct State {
    var packets: [UInt64: RemoteDesktopVideoPacket] = [:]
    var bytes = 0
    var nextID: UInt64 = 0
  }

  private let state = Mutex(State())

  func append(_ packet: RemoteDesktopVideoPacket) -> RDMediaDecodeJob? {
    state.withLock { state in
      // Repairing one gap can release the receiver's entire 64-frame window at once.
      guard state.packets.count < 64, packet.wireByteCount <= 8 * 1024 * 1024 - state.bytes else { return nil }
      // A wire sequence can repeat on a new track while callbacks from the previous one are pending.
      state.nextID &+= 1
      state.packets[state.nextID] = packet
      state.bytes += packet.wireByteCount
      return RDMediaDecodeJob(queue: self, id: state.nextID)
    }
  }

  func invalidate() {
    state.withLock { state in
      state.packets.removeAll(keepingCapacity: true)
      state.bytes = 0
    }
  }

  fileprivate func packet(_ id: UInt64) -> RemoteDesktopVideoPacket? {
    state.withLock { $0.packets[id] }
  }

  fileprivate func contains(_ id: UInt64) -> Bool {
    state.withLock { $0.packets[id] != nil }
  }

  fileprivate func finish(_ id: UInt64) {
    state.withLock { state in
      if let packet = state.packets.removeValue(forKey: id) { state.bytes -= packet.wireByteCount }
    }
  }
}

/// Keep this handle through the decode callback and read the packet only when ready to use it.
public final class RDMediaDecodeJob: Sendable {
  private let queue: RDMediaDecodeQueue
  private let id: UInt64

  fileprivate init(queue: RDMediaDecodeQueue, id: UInt64) {
    self.queue = queue
    self.id = id
  }

  public var packet: RemoteDesktopVideoPacket? { queue.packet(id) }
  public var isCurrent: Bool { queue.contains(id) }

  public func finish() { queue.finish(id) }

  deinit { finish() }
}
