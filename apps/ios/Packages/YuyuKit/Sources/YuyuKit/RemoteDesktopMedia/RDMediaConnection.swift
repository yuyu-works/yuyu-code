import Foundation

/// A single attempt, confined to its viewer's queue. Each native callback captures this attempt,
/// so even callbacks already posted by a closed peer cannot enter a later attempt.
final class RDMediaConnection: @unchecked Sendable {
  enum Event {
    case open(viaNode: Bool)
    case packet(Data)
    case back(RDMediaBack)
  }

  private let queue: DispatchQueue
  private let emit: (Event) -> Void
  private var line = RDMediaLine()
  private var peer: (any RDMediaPeer)?
  private var stream: MuxStream?
  private var opening: Task<Void, Never>?
  private var reader: Task<Void, Never>?
  private var writer: AsyncStream<JSONValue>.Continuation?
  private var opened = false
  private var closed = false

  init(queue: DispatchQueue, emit: @escaping (Event) -> Void) {
    self.queue = queue
    self.emit = emit
  }

  func start(on lane: ClientDataLane, viewerId: String, system: any RDMediaSystem) {
    opening = Task { [weak self, queue] in
      do {
        let servers = P2PValidation.selectStunServers(await system.stunServers())
        let stream = try await lane.openStream(
          target: .plugin(
            pluginId: RemoteDesktopBinaryConstants.pluginId, channel: RemoteDesktopBinaryConstants.mediaChannel),
          initWindow: RemoteDesktopBinaryConstants.controlInitWindow, meta: ["viewerId": .string(viewerId)],
          timeout: .seconds(10))
        queue.async { [weak self] in
          guard let self, !self.closed, !stream.isClosed, !stream.isRemoteEnded else {
            stream.cancel()
            self?.finish(.closed, notify: false)
            return
          }
          self.attach(stream, system: system, servers: servers)
        }
      } catch {
        queue.async { [weak self] in self?.finish(.failed, notify: false) }
      }
    }
  }

  private func attach(_ stream: MuxStream, system: any RDMediaSystem, servers: [String]) {
    self.stream = stream
    let (messages, writer) = AsyncStream.makeStream(of: JSONValue.self)
    self.writer = writer
    Task { [weak self, queue] in
      defer { stream.cancel() }
      do {
        for await message in messages {
          try await stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(message))
        }
      } catch {
        queue.async { [weak self] in self?.finish(.failed, notify: false) }
      }
    }
    do {
      peer = try system.createMediaPeer(iceServers: servers, ssrc: line.ssrc) { [weak self, queue] event in
        queue.async { [weak self] in self?.local(event) }
      }
    } catch {
      return finish(.failed)
    }
    reader = Task { [weak self, queue] in
      var decoder = RemoteDesktopControlDecoder()
      for await event in stream.events {
        guard case .data(let chunk) = event else { break }
        do {
          let signals = try decoder.push(chunk)
          queue.async { [weak self] in
            guard let self, !self.closed else { return }
            stream.consume(chunk.count)
            for message in signals where !self.closed { self.remote(message) }
          }
        } catch {
          queue.async { [weak self] in self?.finish(.failed) }
          return
        }
      }
      queue.async { [weak self] in self?.finish(.closed, notify: false) }
    }
  }

  private func remote(_ message: JSONValue) {
    do {
      switch try line.remote(message) {
      case .answer(let sdp): try peer?.answer(sdp)
      case .candidate(let candidate): try peer?.add(candidate)
      case .back(let reason): finish(reason, notify: false)
      }
    } catch {
      finish(.failed)
    }
  }

  private func local(_ event: RDMediaEvent) {
    guard !closed else { return }
    switch event {
    case .offer, .candidate:
      if !opened { for message in line.local(event) { writer?.yield(message) } }
    case .open:
      guard !opened else { return }
      opened = true
      emit(.open(viaNode: peer?.viaNode == true))
    case .packet(let packet):
      if opened, let bytes = RDMediaLine.unwrap(packet) { emit(.packet(bytes)) }
    case .closed: finish(.closed)
    }
  }

  func send(_ bytes: Data, now: Double) {
    guard opened, !closed, let packet = line.wrap(bytes, now: now) else { return }
    // One full socket buffer only loses this datagram.
    _ = peer?.send(packet)
  }

  private func finish(_ reason: RDMediaBack, notify: Bool = true) {
    guard !closed else { return }
    close(notifying: notify ? reason : nil)
    emit(.back(reason))
  }

  func close(notifying reason: RDMediaBack? = nil) {
    guard !closed else { return }
    closed = true
    opening?.cancel()
    reader?.cancel()
    peer?.close()
    peer = nil
    if let reason, let stream, !stream.isClosed {
      writer?.yield(["type": "media.back", "reason": .string(reason.rawValue)])
      // The writer cancels after flushing. Missing credit cannot hold this stream indefinitely.
      queue.asyncAfter(deadline: .now() + 1) { stream.cancel() }
    } else {
      stream?.cancel()
    }
    writer?.finish()
  }
}
