import Foundation
import Synchronization

/// Shared by both paths of a single viewer. State, feedback, and all native calls are confined to
/// this queue. The two ordered writers can wait for stream credit independently of it.
final class RDMediaSession: @unchecked Sendable {
  private let queue = DispatchQueue(label: "sh.kettu.desktop.media", qos: .userInitiated)
  private let system: any RDMediaSystem
  private let clock: RemoteDesktopWatchdogClock
  private let path: RDViewerDial.Path
  typealias Outbound = RemoteDesktopBinarySession.Outbound
  private let writer: AsyncStream<Outbound>.Continuation
  private let replaceDisplay: @Sendable () -> Void
  private let emit: @Sendable (RemoteDesktopBinaryInbound) -> Void
  private let route: @Sendable (RemoteDesktopRouteKind?) -> Void
  private let viewer = RDMediaViewer()
  private let decoding = RDMediaDecodeQueue()
  private var policy = RDMediaPolicy()
  private var inputs = RDMediaInputCopies()
  private var cursors = RDMediaCursorGate()
  private var connection: RDMediaConnection?
  private var canSetRate = false
  private var trackAllowed = true
  private var videoPort: UInt32?
  private var needsVideoPort = false
  private var needsConfig = false
  private var hasPicture = false
  private let stopping = Mutex(false)
  private var stopped: Bool { stopping.withLock { $0 } }
  private var paused = false
  private var visible = true
  private var openingUntil: Double?
  private var switched: Double?
  private var lastAck = -Double.infinity
  private var displays = RemoteDesktopDisplaySwitch()
  private var mode: RemoteDesktopMode?
  private var controller: String?
  private var viaNode = false
  private var timer: Task<Void, Never>?
  private var deadline: Double?
  private var now: Double { clock.now() / .milliseconds(1) }

  init?(
    on path: RDViewerDial.Path, system: (any RDMediaSystem)?, clock: RemoteDesktopWatchdogClock,
    writer: AsyncStream<Outbound>.Continuation, replaceDisplay: @escaping @Sendable () -> Void,
    emit: @escaping @Sendable (RemoteDesktopBinaryInbound) -> Void,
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
    self.replaceDisplay = replaceDisplay
    self.emit = emit
    self.route = route
  }

  func control(_ message: RemoteDesktopHostToViewerControl, json: JSONValue) {
    queue.async { [self] in
      if json["type"] == "cursor.image", let id = json["id"]?.stringValue { cursors.image(id) }
      if case .cursorState = message, !cursors.reliable(json) { return }
      switch message {
      case .sessionReady(let id, let mode, _, _, _, _, _, _, let holder, _, _, let capabilities):
        if id == path.viewerId {
          updateDisplays(message)
          update(mode: mode, holder: holder)
        }
        // Older versions default a missing codec to H.264 for display, never for negotiation.
        canSetRate = id == path.viewerId && json["codec"] == "h264" && capabilities.names.contains("video.rate")
        if !canSetRate { reset() }
        tryMedia()
      case .modeChanged(let id, let mode, let holder) where id == path.viewerId:
        update(mode: mode, holder: holder)
      case .displaysChanged, .notice:
        updateDisplays(message)
      case .sessionPong(let id, _, _) where id < 0:
        perform(policy.pong(id, now: now))
        return
      default: break
      }
      emit(.control(message))
    }
  }

  func bindVideo(_ id: UInt32, allowTrack: Bool) {
    queue.async { [self] in
      guard !needsVideoPort else { return }
      if videoPort != id {
        viewer.forgetDisplay(newPort: true)
        changed()
      }
      videoPort = id
      trackAllowed = allowTrack
    }
  }

  func allowTrack(_ value: Bool) {
    queue.async { [self] in
      guard trackAllowed != value else { return }
      trackAllowed = value
      if value { tryMedia() } else { changed() }
    }
  }

  func video(_ packet: RemoteDesktopVideoPacket, from port: UInt32) {
    queue.async { [self] in
      guard !stopped else { return }
      guard videoPort == port, !paused, displays.accepts(packet.asFrame(viewerId: path.viewerId)) else {
        return acknowledge(packet)
      }
      let accepted = viewer.video(packet, requireConfig: needsConfig)
      guard !accepted.isEmpty else { return acknowledge(packet) }
      needsConfig = false
      for frame in accepted { emit(.video(frame)) }
      if visible && !hasPicture {
        hasPicture = true
        tryMedia()
      }
    }
  }

  // A withheld packet still occupies a slot in the host's reliable video window.
  private func acknowledge(_ packet: RemoteDesktopVideoPacket) {
    let elapsed = ContinuousClock.now - RemoteDesktopReceiveAckScheduler.timeOrigin
    writer.yield(Outbound(message: .videoAck(
      seq: Int(packet.seq), recvAtUs: max(0, Int64(elapsed / .microseconds(1))), bytes: packet.wireByteCount)))
  }

  func write(_ item: Outbound) {
    queue.async { [self] in
      switch item.message {
      case .videoAck(let seq, _, _, let decodeMs) where switched != nil:
        let at = now
        guard let decodeMs, decodeMs.isFinite, at - lastAck >= 500 else { return }
        lastAck = at
        writer.yield(Outbound(message: .videoAck(seq: seq, decodeMs: decodeMs)))
        return
      case .videoPause(let value):
        paused = value
        if value { changed() }
      case .sessionSelectDisplay(let index):
        // Only the page knows whether the user selected this display or a saved view was restored.
        displays.begin(index: index, automatic: true)
        viewer.forgetDisplay()
        changed()
      case .sessionSetQuality, .sessionSetMode, .sessionTakeOver:
        changed()
      default: break
      }
      writer.yield(item)
    }
  }

  func prepare(_ message: JSONValue) -> JSONValue {
    guard RDMediaInputCopies.orders(message) else { return message }
    return queue.sync { inputs.prepare(message) }
  }

  // The mux calls this after writing the final fragment, before preparing the next message.
  func sent(_ message: JSONValue) {
    guard RDMediaInputCopies.orders(message) else { return }
    queue.async { [self] in
      let at = now
      if let bytes = inputs.sent(message, now: at) { sendSide(bytes, now: at) }
      schedule()
    }
  }

  private func sendSide(_ data: Data, now: Double) {
    if !stopped, let bytes = RDMediaSide.encode(data) { connection?.send(bytes, now: now) }
  }

  func setVisible(_ value: Bool) {
    queue.async { [self] in
      guard visible != value else { return }
      visible = value
      if !value { changed() }
    }
  }

  func stop() {
    // Cancellation must win even while the queue is busy recovering a picture.
    stopping.withLock { $0 = true }
    decoding.invalidate()
    queue.async { [self] in reset() }
  }

  private func updateDisplays(_ message: RemoteDesktopHostToViewerControl) {
    let previous = displays.active?.index
    let known = displays.hasTarget
    let change = displays.receive(message, foreground: visible)
    if change.coverPicture {
      decoding.invalidate()
      viewer.afterSeq = displays.afterSeq
      lastAck = -Double.infinity
    }
    if change.clearPicture || change.lostPicture {
      // A reliable delta can be the first wake signal. Disconnect already drops a media source.
      if !change.lostPicture { viewer.forgetDisplay() }
      changed()
      // Sleep clears the picture too, but only a removed or recycled monitor needs a new port.
      if !change.lostPicture, known, previous == displays.activeIndex || displays.missing {
        if path.node == nil {
          needsVideoPort = true
          videoPort = nil
        } else {
          needsConfig = true
          writer.yield(Outbound(message: .videoRequestKeyframe))
        }
      }
    }
    if needsVideoPort, displays.active != nil, !displays.missing {
      needsVideoPort = false
      replaceDisplay()
    }
  }

  private func update(mode: RemoteDesktopMode?, holder: RemoteDesktopControllerInfo?) {
    if self.mode != nil && (mode != self.mode || controller != holder?.viewerId) { changed() }
    self.mode = mode
    controller = holder?.viewerId
  }

  private func changed() {
    hasPicture = false
    reset()
  }

  private func reset() {
    policy.reset()
    disconnect()
    schedule()
  }

  private func tryMedia() {
    guard !stopped, trackAllowed, visible, !paused, canSetRate, hasPicture else { return }
    perform(policy.start(now: now))
  }

  private func perform(_ action: RDMediaPolicy.Action?) {
    guard !stopped else { return }
    switch action {
    case .ping(let id):
      writer.yield(Outbound(message: .sessionPing(id: id, sentAtMs: 0)))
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
      inputs.setOpen(true)
      if let report = viewer.open(now: at) { connection.send(report, now: at) }
    case .packet(let bytes):
      if let data = RDMediaSide.decode(bytes) {
        if let state = cursors.copy(data), let cursor = RemoteDesktopHostToViewerControl(json: state) {
          emit(.control(cursor))
        }
        return
      }
      let pictures = viewer.receive(bytes, now: at)
      if switched == nil && !pictures.isEmpty {
        switched = at
        lastAck = -Double.infinity
        route(viaNode ? .rdRelay : .p2p)
      }
      for packet in pictures {
        guard let job = decoding.append(packet) else {
          // A dropped delta breaks every subsequent prediction. Discard the whole generation,
          // keeping control and the last displayed picture until a reliable configuration + IDR.
          retry(.failed, now: at)
          viewer.forgetDisplay()
          needsConfig = true
          hasPicture = false
          emit(.mediaOverflow)
          break
        }
        emit(.mediaVideo(job))
      }
    case .back:
      retry(now: at)
    }
    schedule()
  }

  private func disconnect(_ reason: RDMediaBack? = nil) {
    decoding.invalidate()
    inputs.setOpen(false)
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
    var next = (needsConfig ? nil : policy.next) ?? openingUntil ?? viewer.nextTick
    if let copy = inputs.nextDeadline { next = min(next ?? copy, copy) }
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
    guard !stopped else { return }
    let at = now
    while let copy = inputs.poll(now: at) { sendSide(copy, now: at) }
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
