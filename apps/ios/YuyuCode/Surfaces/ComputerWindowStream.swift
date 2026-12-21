import ImageIO
import Observation
import UIKit
import YuyuKit

/// A page owns exactly one subscription. No frame or input survives a new subscription.
@MainActor @Observable
final class ComputerWindowStream {
  private(set) var viewer = ComputerLiveViewer(requestId: "")
  private var picture: (seq: Int, image: UIImage)?
  @ObservationIgnored private var decoding = false
  private(set) var failure: String?
  private(set) var stage: ClientDataLane.DialStage?
  private(set) var pendingNodeName: String?
  private(set) var connected = false
  private(set) var route: DataLaneRouteKind?
  private(set) var stale = false
  private(set) var routeFailure: DataLaneFailure?
  private(set) var peerFailure: P2pFailureReason?

  @ObservationIgnored private var approval: CheckedContinuation<Bool, Never>?
  @ObservationIgnored private var remote: RemoteChannel?
  @ObservationIgnored private var lane: ClientDataLane?
  @ObservationIgnored private var stream: MuxStream?
  @ObservationIgnored private var subscription: Task<Void, Never>?
  @ObservationIgnored private var heartbeat: Task<Void, Never>?
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var writing: Task<Void, Never>?
  @ObservationIgnored private var deadline: Task<Void, Never>?
  @ObservationIgnored private var lastStatus = ContinuousClock.now
  @ObservationIgnored private var receivedAt = ContinuousClock.now

  var reason: String? { failure ?? viewer.reason }
  var controlling: Bool { viewer.hasControl }
  var canType: Bool { viewer.canType }
  var canTakeOver: Bool { viewer.canTakeOver }
  var image: UIImage? { picture?.image }
  var sequence: Int? { picture?.seq }

  func start(_ host: HostModel, sessionId: String) {
    stop()
    guard let remote = host.remote, host.state.isConnected else {
      failure = "host_offline"
      return
    }
    guard host.features.contains(computerLiveFeature), host.features.contains(dataLaneFeature) else {
      failure = "update_host"
      return
    }
    self.remote = remote
    let id = UUID().uuidString.lowercased()
    viewer = ComputerLiveViewer(requestId: id)
    timeout("host_timeout")
    subscription = Task {
      do {
        try await host.screens.confirmShowing(sessionId)
        guard current(id) else { return }
        let events = try await remote.subscribeComputerLive(requestId: id, sessionId: sessionId)
        defer { Task { await remote.unsubscribeComputerLive(id) } }
        for await status in events {
          guard current(id) else { return }
          let previous = viewer.status
          if failure != nil && status.state != .ended && status.state != .unavailable { continue }
          guard viewer.receive(status) else { continue }
          lastStatus = .now
          guard previous != status else { continue }
          if previous == nil {
            deadline?.cancel()
            heartbeat = Task { await renew(remote, id: id) }
          }
          switch status.state {
          case .ended, .unavailable:
            return stop(status.reason ?? "unknown")
          case .waiting:
            deadline?.cancel()
            picture = nil
          case .ready:
            picture = nil
            if reading == nil, let viewerId = status.viewerId {
              open(remote, host: host, id: id, viewerId: viewerId)
            } else if connected {
              timeout("frame_timeout")
            }
          case .streaming:
            // An in-flight image for the previous permission set must never be
            // acknowledged. Start a fresh subscription with no outstanding frame.
            if previous?.state == .streaming && previous?.actions != status.actions {
              start(host, sessionId: sessionId)
              return
            }
            picture = nil
            present()
          }
        }
        if current(id) { stop("host_offline") }
      } catch {
        if current(id) { stop((error as? HostRequestError)?.computerLiveReason ?? "host_offline") }
      }
    }
  }

  func stop(_ reason: String? = nil) {
    let id = viewer.requestId
    viewer = ComputerLiveViewer(requestId: "")
    picture = nil
    failure = reason
    stage = nil
    connected = false
    route = nil
    routeFailure = nil
    peerFailure = nil
    stale = false
    subscription?.cancel()
    subscription = nil
    heartbeat?.cancel()
    heartbeat = nil
    deadline?.cancel()
    deadline = nil
    reading?.cancel()
    reading = nil
    writing?.cancel()
    writing = nil
    resolveNode(false)
    if let remote { Task { await remote.unsubscribeComputerLive(id) } }
    remote = nil
    stream?.cancel()
    stream = nil
    lane?.close()
    lane = nil
  }

  private func current(_ id: String) -> Bool {
    !Task.isCancelled && !id.isEmpty && viewer.requestId == id
  }

  private func renew(_ remote: RemoteChannel, id: String) async {
    while (try? await Task.sleep(for: .seconds(5))) != nil, current(id) {
      if ContinuousClock.now - lastStatus >= .seconds(12) { return stop("host_timeout") }
      let sent = await remote.renewComputerLive(id)
      if !sent && current(id) { return stop("host_offline") }
    }
  }

  private func timeout(_ reason: String) {
    deadline?.cancel()
    let id = viewer.requestId
    deadline = Task {
      try? await Task.sleep(for: .seconds(5))
      if current(id) { stop(reason) }
    }
  }

  private func open(_ remote: RemoteChannel, host: HostModel, id: String, viewerId: String) {
    stage = .dialingDirect
    reading = Task { [self] in
      do {
        let opened = try await ClientDataLane.openComputerLive(
          via: remote, viewerId: viewerId,
          approveNode: { [weak self] node in
            await self?.approve(node, host: host, id: id) ?? false
          },
          onStage: { [weak self] stage in
            Task { @MainActor in
              guard let self, self.current(id), !self.connected else { return }
              self.stage = stage
            }
          },
          onClose: { [weak self] error in
            Task { @MainActor in self?.closed(id, error: error) }
          })
        guard current(id) else {
          opened.stream.cancel()
          opened.lane.close()
          return
        }
        lane = opened.lane
        stream = opened.stream
        route = opened.lane.routeKind
        connected = true
        stage = nil
        if viewer.status?.state != .waiting { timeout("frame_timeout") }
        var decoder = ComputerLiveDecoder()
        for await event in opened.stream.events {
          guard current(id), failure == nil else { return }
          switch event {
          case .data(let data):
            let packets = try decoder.push(data)
            opened.stream.consume(data.count)
            for packet in packets where current(id) {
              guard viewer.receive(packet) else { continue }
              switch packet {
              case .frame:
                present()
              case .result(let result):
                deadline?.cancel()
                if viewer.frame == nil { picture = nil }
                if result.ok && !(viewer.canClick || viewer.canType) { timeout("frame_timeout") }
                if viewer.reason == "stale_frame" { refresh() }
              }
            }
          case .end: return closed(id, error: nil)
          case .closed(let error): return closed(id, error: error)
          }
        }
        closed(id, error: nil)
      } catch {
        guard current(id) else { return }
        let failure = error as? HostRequestError
        stop(failure?.computerLiveReason ?? (error is ComputerLiveError ? "capture_failed" : "host_offline"))
        routeFailure = failure?.dataLaneFailure
        peerFailure = failure?.p2pReason
      }
    }
  }

  private func closed(_ id: String, error: HostRequestError?) {
    guard current(id), failure == nil else { return }
    // The control connection may still have a more precise terminal reason in flight.
    let reason = error?.computerLiveReason ?? "host_offline"
    picture = nil
    viewer.revoke()
    connected = false
    stream = nil
    failure = reason
    deadline?.cancel()
    deadline = Task {
      try? await Task.sleep(for: .milliseconds(300))
      if current(id) { stop(reason) }
    }
  }

  private func approve(_ node: RDNode, host: HostModel, id: String) async -> Bool {
    guard current(id), let account = host.app?.account, let owner = account.signedInId.value else { return false }
    return await approveSponsoredNode(node, account: account, id: owner) {
      let accepted = await withTaskCancellationHandler {
        await withCheckedContinuation { (reply: CheckedContinuation<Bool, Never>) in
          guard current(id), approval == nil else { return reply.resume(returning: false) }
          pendingNodeName = node.name
          approval = reply
        }
      } onCancel: {
        Task { @MainActor [weak self] in
          if self?.viewer.requestId == id { self?.resolveNode(false) }
        }
      }
      return accepted && current(id) && host.state.isConnected
    }
  }

  func resolveNode(_ accepted: Bool) {
    let reply = approval
    approval = nil
    pendingNodeName = nil
    reply?.resume(returning: accepted)
  }

  private func present() {
    guard viewer.frame != nil else {
      picture = nil
      timeout("frame_timeout")
      return
    }
    receivedAt = .now
    guard !decoding else { return }
    decoding = true
    // The worker also spans resubscriptions. Don't queue a decode for every status change.
    Task {
      defer { decoding = false }
      while let frame = viewer.frame, failure == nil {
        let id = viewer.requestId
        let decoded = await Task.detached(priority: .userInitiated) { Self.decode(frame) }.value
        guard id == viewer.requestId, viewer.frame?.seq == frame.seq else { continue }
        guard let decoded else { return stop("capture_failed") }
        stale = false
        // Publish the pixels and their sequence together. A pending decode is never tappable.
        picture = (frame.seq, decoded)
        return
      }
    }
  }

  nonisolated private static func decode(_ frame: ComputerLiveFrame) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(frame.jpeg as CFData, nil),
      CGImageSourceGetCount(source) == 1,
      let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      info[kCGImagePropertyPixelWidth] as? Int == frame.width,
      info[kCGImagePropertyPixelHeight] as? Int == frame.height,
      let pixels = CGImageSourceCreateImageAtIndex(
        source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary),
      CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
      pixels.width == frame.width, pixels.height == frame.height
    else { return nil }
    return UIImage(cgImage: pixels)
  }

  func displayed(_ seq: Int, requestId: String) {
    guard viewer.requestId == requestId, picture?.seq == seq, let frame = viewer.frame, frame.seq == seq,
      let ack = viewer.ack(frame)
    else { return }
    if !viewer.pending { deadline?.cancel() }
    send(ack)
  }

  func refresh() {
    if let bytes = viewer.refresh() {
      timeout("frame_timeout")
      send(bytes)
    }
  }

  private func fresh() -> Bool {
    guard ContinuousClock.now - receivedAt < .seconds(10) else {
      stale = true
      refresh()
      return false
    }
    return true
  }

  func takeOver() {
    guard fresh(), let bytes = viewer.takeOver() else { return }
    timeout("host_timeout")
    send(bytes, intent: viewer.pendingId)
  }

  func click(seq: Int, u: Double, v: Double) {
    guard sequence == seq, fresh(), let bytes = viewer.click(u: u, v: v) else { return }
    timeout("host_timeout")
    send(bytes, intent: viewer.pendingId)
  }

  func type(_ text: String) -> Bool {
    guard fresh(), let bytes = viewer.type(text) else { return false }
    timeout("host_timeout")
    send(bytes, intent: viewer.pendingId)
    return true
  }

  func revoke() {
    deadline?.cancel()
    picture = nil
    viewer.revoke()
  }

  private func send(_ data: Data?, intent: Int? = nil) {
    guard let stream, let data else { return }
    // An input for an image must never overtake its acknowledgment.
    let previous = writing
    let id = viewer.requestId
    writing = Task {
      await previous?.value
      guard current(id), self.stream === stream, intent == nil || viewer.pendingId == intent else { return }
      do {
        try await stream.write(data)
      } catch {
        if current(id) { stop("host_offline") }
      }
    }
  }
}
