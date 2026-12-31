import Foundation

/// Shared by both paths of a single viewer. State, feedback, and all native calls are confined to
/// this queue. The two ordered writers can wait for stream credit independently of it.
final class RDMediaSession: @unchecked Sendable {
  private let queue = DispatchQueue(label: "sh.kettu.desktop.media", qos: .userInitiated)
  private let system: any RDMediaSystem
  private let clock: RemoteDesktopWatchdogClock
  private let path: RDViewerDial.Path
  private let writer: AsyncStream<JSONValue>.Continuation
  private let emit: @Sendable (RemoteDesktopBinaryInbound) -> Void
  private let route: @Sendable (RemoteDesktopRouteKind?) -> Void
  private let viewer = RDMediaViewer()
  private var policy = RDMediaPolicy()
  private var connection: RDMediaConnection?
  private var canSetRate = false
  private var hasPicture = false
  private var stopped = false
  private var paused = false
  private var openingUntil: Double?
  private var switched: Double?
  private var viaNode = false
  private var timer: Task<Void, Never>?
  private var deadline: Double?
  private var now: Double { clock.now() / .milliseconds(1) }

  init?(
    on path: RDViewerDial.Path, system: (any RDMediaSystem)?, clock: RemoteDesktopWatchdogClock,
    writer: AsyncStream<JSONValue>.Continuation, emit: @escaping @Sendable (RemoteDesktopBinaryInbound) -> Void,
    route: @escaping @Sendable (RemoteDesktopRouteKind?) -> Void
  ) {
    guard let system, path.lane.welcomeFeatures.contains(RemoteDesktopBinaryConstants.mediaFeature) else { return nil }
    switch path.lane.routeKind {
    case .direct, .lanDirect, .p2p: break
    case .rdRelay where path.node != nil: break
    default: return nil
    }
    self.system = system
    self.path = path
    self.clock = clock
    self.writer = writer
    self.emit = emit
    self.route = route
  }

  func control(_ message: RemoteDesktopHostToViewerControl, json: JSONValue) {
    queue.async { [self] in
      switch message {
      case .sessionReady(let id, _, _, _, _, _, _, _, _, _, _, let capabilities):
        // Older versions default a missing codec to H.264 for display, never for negotiation.
        canSetRate = id == path.viewerId && json["codec"] == "h264" && capabilities.names.contains("video.rate")
        if !canSetRate { reset() }
        tryMedia()
      case .sessionPong(let id, _, _) where id < 0:
        perform(policy.pong(id, now: now))
        return
      default: break
      }
      emit(.control(message))
    }
  }

  func video(_ packet: RemoteDesktopVideoPacket) {
    queue.async { [self] in
      guard !stopped else { return }
      let accepted = viewer.video(packet)
      for frame in accepted { emit(.video(frame)) }
      if !hasPicture && !accepted.isEmpty {
        hasPicture = true
        tryMedia()
      }
    }
  }

  func write(_ message: RemoteDesktopViewerToHostControl) {
    queue.async { [self] in
      if case .videoPause(let value) = message {
        paused = value
        if value { reset() }
      }
      writer.yield(message.json)
    }
  }

  func stop() {
    queue.async { [self] in
      stopped = true
      reset()
    }
  }

  private func reset() {
    policy.reset()
    disconnect()
    schedule()
  }

  private func tryMedia() {
    guard !stopped, !paused, canSetRate, hasPicture else { return }
    perform(policy.start(now: now))
  }

  private func perform(_ action: RDMediaPolicy.Action?) {
    switch action {
    case .ping(let id):
      writer.yield(RemoteDesktopViewerToHostControl.sessionPing(id: id, sentAtMs: 0).json)
    case .connect:
      let line = RDMediaConnection(queue: queue) { [weak self] in self?.handle($0) }
      connection = line
      openingUntil = now + 10_000
      line.start(on: path.lane, viewerId: path.viewerId, system: system)
    case nil: break
    }
    schedule()
  }

  private func handle(_ event: RDMediaConnection.Event) {
    guard let connection, !stopped else { return }
    let at = now
    switch event {
    case .open(let relayed):
      openingUntil = nil
      viaNode = relayed
      if let report = viewer.open(now: at) { connection.send(report, now: at) }
    case .packet(let bytes):
      if RDMediaSide.decode(bytes) != nil { return }
      let pictures = viewer.receive(bytes, now: at)
      if switched == nil && !pictures.isEmpty {
        switched = at
        route(viaNode ? .rdRelay : .p2p)
      }
      for packet in pictures { emit(.video(packet)) }
    case .back:
      retry(now: at)
    }
    schedule()
  }

  private func disconnect(_ reason: RDMediaBack? = nil) {
    connection?.close(notifying: reason)
    connection = nil
    openingUntil = nil
    viewer.disconnect()
    if switched != nil { route(nil) }
    switched = nil
  }

  private func retry(_ reason: RDMediaBack? = nil, now: Double) {
    let ran = switched.map { now - $0 } ?? 0
    disconnect(reason)
    policy.retry(after: ran, now: now)
  }

  /// Keep a single wake-up. An arriving shard normally leaves the scheduled tick untouched.
  private func schedule() {
    let next = policy.next ?? openingUntil ?? viewer.nextTick
    guard deadline != next else { return }
    timer?.cancel()
    deadline = next
    guard let next else { return }
    timer = Task { [weak self, queue, clock] in
      let delay = Duration.milliseconds(next) - clock.now()
      if delay > .zero {
        do { try await clock.sleep(delay) } catch { return }
      }
      guard !Task.isCancelled else { return }
      queue.async { [weak self] in
        guard let self, self.deadline == next else { return }
        self.deadline = nil
        self.tick()
      }
    }
  }

  private func tick() {
    let at = now
    if let openingUntil, at >= openingUntil {
      retry(.failed, now: at)
    } else if let next = viewer.nextTick, next <= at {
      let tick = viewer.tick(now: at)
      if let reason = tick.back { retry(reason, now: at) }
      if let report = tick.report { connection?.send(report, now: at) }
    } else {
      perform(policy.poll(now: at))
    }
    schedule()
  }
}
