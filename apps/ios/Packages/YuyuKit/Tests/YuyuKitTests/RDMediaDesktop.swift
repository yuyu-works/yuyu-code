import Foundation
import Synchronization
import Testing

@testable import YuyuKit

final class TestMediaPeer: RDMediaPeer {
  private struct State {
    var answered = false
    var candidates = [PeerIceCandidate]()
    var sent = [Data]()
    var closed = false
    var usedMain = false
  }
  private let state = Mutex(State())
  private let blocked = Mutex(false)
  private let resume = DispatchSemaphore(value: 0)
  func holdNextSend() { blocked.withLock { $0 = true } }
  func resumeSend() { resume.signal() }
  let event: @Sendable (RDMediaEvent) -> Void
  let viaNode: Bool
  var answered: Bool { state.withLock { $0.answered } }
  var candidates: [PeerIceCandidate] { state.withLock { $0.candidates } }
  var closed: Bool { state.withLock { $0.closed } }
  var usedMain: Bool { state.withLock { $0.usedMain } }
  var sent: [Data] { state.withLock { $0.sent }.compactMap(RDMediaLine.unwrap) }
  var copies: [Data] { sent.compactMap(RDMediaSide.decode) }

  init(viaNode: Bool, emit: @escaping @Sendable (RDMediaEvent) -> Void) {
    event = emit
    self.viaNode = viaNode
  }

  func answer(_ sdp: String) throws {
    #expect(sdp == RDMediaLineTests.sdp)
    state.withLock { $0.answered = true }
  }
  func add(_ candidate: PeerIceCandidate) { state.withLock { $0.candidates.append(candidate) } }
  func send(_ packet: Data) -> Bool {
    let sent = state.withLock {
      guard !$0.closed else { return false }
      if Thread.isMainThread { $0.usedMain = true }
      $0.sent.append(packet)
      return true
    }
    if blocked.withLock({ value in
      defer { value = false }; return value
    }) {
      _ = resume.wait(timeout: .now() + 5)
    }
    return sent
  }
  func close() { state.withLock { $0.closed = true } }

  func receive(_ payload: Data) throws {
    var line = RDMediaLine()
    let wrapped = line.wrap(payload, now: 1)
    event(.packet(try #require(wrapped)))
  }

  func picture(_ seq: UInt32, frame: UInt32 = 1, kind: RemoteDesktopFrame.Kind = .key, display: Int = 0) throws {
    let packet = rdMediaFrame(seq, kind: kind, display: display)
    let data = try RemoteDesktopBinaryCodec.encodeVideoPacket(packet)
    try receive(rdTestShard(frame: frame, sequence: frame, key: kind == .key, bytes: data.count, payload: data))
  }
}

private final class MediaPeers: RDMediaSystem {
  private let peers = Mutex([TestMediaPeer]())
  var all: [TestMediaPeer] { peers.withLock { $0 } }
  let viaNode: Bool

  init(viaNode: Bool) { self.viaNode = viaNode }
  func stunServers() async -> [String] { [] }

  func createMediaPeer(iceServers: [String], ssrc: UInt32, emit: @escaping @Sendable (RDMediaEvent) -> Void)
    throws -> any RDMediaPeer
  {
    #expect(!Thread.isMainThread)
    let peer = TestMediaPeer(viaNode: viaNode, emit: emit)
    peers.withLock { $0.append(peer) }
    emit(.candidate(.init(candidate: RDMediaLineTests.ice, sdpMid: "v")))
    emit(.offer(RDMediaLineTests.sdp))
    return peer
  }
}

func rdMediaFrame(_ seq: UInt32, kind: RemoteDesktopFrame.Kind = .key, display: Int = 0) -> RemoteDesktopVideoPacket {
  RemoteDesktopVideoPacket(
    kind: kind, displayIndex: display, cursorIncluded: false, hardwareEncoded: true,
    seq: seq, timestampUs: UInt64(seq), width: 1280, height: 720, payload: Data([1, 2, 3]))
}

@MainActor func waitForMedia(_ place: SourceLocation = #_sourceLocation, _ done: () -> Bool) async throws {
  let deadline = ContinuousClock.now + patience
  while !done(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(2)) }
  try #require(done(), sourceLocation: place)
}

/// Only the track and time are simulated. All four channels run through the real encrypted mux.
@MainActor final class RDMediaDesktop {
  let time = DesktopClock()
  let device: MemoryTransport
  let lane: ClientDataLane
  let session: RemoteDesktopBinarySession
  private let system: MediaPeers
  var peers: [TestMediaPeer] { system.all }
  private(set) var channels = [String]()
  private(set) var control: MuxStream?
  private(set) var video: MuxStream?
  private(set) var videos = [MuxStream]()
  private(set) var pendingVideo: MuxIncomingRequest?
  private(set) var pendingControl: MuxIncomingRequest?
  var holdVideo = false
  var holdControl = false
  private(set) var endedVideo = 0
  private final class Cost: Sendable {
    let value = Mutex((false, false))
  }
  private let cost = Cost()
  func setCost(expensive: Bool = false, constrained: Bool = false, notify: Bool = true) {
    cost.value.withLock { $0 = (expensive, constrained) }
    if notify { session.refreshVideoLimit() }
  }
  func acceptVideo() throws {
    let request = try #require(pendingVideo)
    pendingVideo = nil
    video = request.accept()
    if let video { videos.append(video) }
  }
  func acceptControl() throws {
    let request = try #require(pendingControl)
    pendingControl = nil
    holdControl = false
    accept(request)
  }
  private(set) var media = [MuxStream]()
  private(set) var messages = [JSONValue]()
  private(set) var finished = Set<UInt32>()
  private(set) var signals = [JSONValue]()
  var holdDecode = false
  private(set) var decoding: [RDMediaDecodeJob] = []
  private(set) var overflows = 0
  private(set) var pictures = [RemoteDesktopVideoPacket]()
  private(set) var routes = [RemoteDesktopRouteKind?]()
  private(set) var controls = [RemoteDesktopHostToViewerControl]()
  var reject = false
  var hold = false
  private(set) var pending: MuxIncomingRequest?
  var viewer: JSONValue { control?.meta?["viewerId"] ?? .null }
  var pings: [Int] { messages.compactMap { $0["type"] == "session.ping" ? $0["id"]?.intValue : nil } }
  var acks: [JSONValue] { messages.filter { $0["type"] == "video.ack" } }

  init(
    route: DataLaneRouteKind = .direct, advertised: Bool = true, native: Bool = true, viaNode: Bool = false,
    params: RemoteDesktopBinaryOpenParams = .init(), expensive: Bool = false, constrained: Bool = false
  ) throws {
    let (device, computer) = MemoryTransport.pair()
    self.device = device
    let ciphers = try connectedCiphers()
    var features: Set<String> = [dataLaneFeature]
    if advertised { features.insert("remote-desktop-media") }
    if route == .rdRelay { features.insert(rdRelayFeature) }
    lane = ClientDataLane(
      transport: device, channel: NoiseChannel(ciphers: ciphers.device), routeKind: route,
      welcomeVersion: 1, welcomeFeatures: features)
    var path = RDViewerDial.Path(way: route.way, viewerId: RemoteDesktopBinarySession.generateViewerId(), lane: lane)
    if route == .rdRelay {
      path.node = RDNode(
        id: "node", name: "Example", origin: "https://example.invalid", pin: "sample", generation: 1, maxStreams: 3)
      lane.restrictDesktop(to: path.viewerId)
    }
    system = MediaPeers(viaNode: viaNode)
    cost.value.withLock { $0 = (expensive, constrained) }
    session = RemoteDesktopBinarySession.attach(
      path: path, params: params, ownsLane: route == .rdRelay, mediaSystem: native ? system : nil,
      mediaClock: time.clock, networkCost: { [cost] in cost.value.withLock { $0 } })
    Task { [weak self, session] in
      for await event in session.events {
        switch event {
        case .videoEnded: self?.endedVideo += 1
        case .mediaRoute(let route): self?.routes.append(route)
        case .video(let packet): self?.pictures.append(packet)
        case .mediaVideo(let job):
          if self?.holdDecode == true {
            self?.decoding.append(job)
          } else {
            if let packet = job.packet { self?.pictures.append(packet) }
            job.finish()
          }
        case .mediaOverflow: self?.overflows += 1
        case .control(let control): self?.controls.append(control)
        case .closed, .error, .fallbackRpc: Issue.record("Media failure ended the desktop")
        default: break
        }
      }
    }
    Task { [weak self] in
      var incoming = NoiseChannel(ciphers: ciphers.host)
      let transport = NoiseStreamMuxTransport(transport: computer, channel: incoming)
      let mux = StreamMux(
        role: .responder, transport: transport,
        onIncoming: { [weak self] request in
          MainActor.assumeIsolated { self?.accept(request) }
        })
      defer { mux.close() }
      while let frame = try? await computer.receive() {
        switch try incoming.open(frame) {
        case .json(let json)?: mux.handleJson(json)
        case .bytes(let id, let data)?: mux.handleBytes(stream: id, data: data)
        case nil: continue
        }
      }
    }
  }

  private func accept(_ request: MuxIncomingRequest) {
    guard case .plugin(RemoteDesktopBinaryConstants.pluginId, let channel) = request.target else {
      Issue.record("Unexpected stream target")
      return request.reject()
    }
    if channel == "rd/control" && holdControl {
      pendingControl = request
      return
    }
    channels.append(channel)
    let stream: MuxStream
    switch channel {
    case "rd/control":
      stream = request.accept()
      control = stream
    case "rd/video":
      #expect(request.meta?["viewerId"] == viewer)
      if holdVideo { pendingVideo = request; return }
      let accepted = request.accept()
      video = accepted
      videos.append(accepted)
      return
    case "rd/audio", "rd/clip":
      #expect(request.meta == ["viewerId": viewer, "v": 1])
      _ = request.accept()
      return
    case "rd/media":
      #expect(request.meta == ["viewerId": viewer])
      #expect(request.initWindow == 262_144)
      if reject { return request.reject() }
      if hold { pending = request; return }
      #expect(media.allSatisfy { $0.isClosed })
      stream = request.accept()
      media.append(stream)
    default:
      Issue.record("Unexpected desktop stream")
      return request.reject()
    }
    Task { [weak self] in
      defer { self?.finished.insert(stream.id) }
      var decoder = RemoteDesktopControlDecoder()
      for await event in stream.events {
        guard case .data(let bytes) = event else { continue }
        stream.consume(bytes.count)
        let values = try decoder.push(bytes)
        if channel == "rd/control" { self?.messages += values } else { self?.signals += values }
      }
    }
  }

  func say(_ json: JSONValue, signal: Bool = false) async throws {
    let stream = try #require(signal ? media.last : control)
    try await stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(json))
  }

  func ready(
    codec: JSONValue? = "h264", rate: Bool = true, id: JSONValue? = nil, sharing: Bool = false, pictures: Bool = true
  ) async throws {
    try await waitForMedia { self.video != nil }
    let count = controls.count
    var value: JSONObject = [
      "type": "session.ready", "viewerId": id ?? viewer, "mode": "control",
      "displays": [["id": 1, "index": 0]],
      "capabilities": .array((rate ? ["video.rate"] : []) + (pictures ? ["cursor.image"] : [])),
    ]
    value["codec"] = codec
    if sharing {
      value["clipboard"] = true
      value["capabilities"] = ["video.rate", "audio.listen", "clipboard.image"]
    }
    try await say(.object(value))
    try await waitForMedia { self.controls.count > count }
  }

  func picture(_ seq: UInt32, kind: RemoteDesktopFrame.Kind = .key, display: Int = 0) async throws {
    let stream = try #require(video)
    try await stream.write(RemoteDesktopBinaryCodec.encodeVideoPacket(rdMediaFrame(seq, kind: kind, display: display)))
  }

  func probe(start: Int = 1, rtts: [Int] = [25, 50, 100]) async throws {
    for (offset, ms) in rtts.enumerated() {
      if offset != 0 { try await time.pass(.milliseconds(200)) }
      let count = start + offset
      try await waitForMedia { self.pings.count == count && self.time.isSlept }
      let id = try #require(pings.last)
      #expect(id == -count)
      time.skip(.milliseconds(ms))
      try await say(["type": "session.pong", "id": .int(id)])
      try await barrier()
    }
  }

  /// A matching positive pong after prior messages establishes that the reader processed them.
  func barrier() async throws {
    let n = controls.count + 1
    try await say(["type": "session.pong", "id": .int(n)])
    try await waitForMedia {
      self.controls.contains {
        if case .sessionPong(n, _, _) = $0 { return true }; return false
      }
    }
  }

  func openTrack(attempt: Int = 1, open: Bool = true) async throws -> TestMediaPeer {
    try await waitForMedia {
      self.peers.count == attempt && self.signals.filter { $0["type"] == "media.offer" }.count == attempt
        && self.signals.last?["type"] == "media.candidate"
    }
    let peer = try #require(peers.last)
    try await say(["type": "media.answer", "sdp": .string(RDMediaLineTests.sdp)], signal: true)
    try await say(["type": "media.candidate", "candidate": .string(RDMediaLineTests.ice), "mid": "v"], signal: true)
    try await waitForMedia { peer.answered && peer.candidates.count == 1 }
    if open {
      peer.event(.open)
      try await barrier()
      try await waitForMedia { !peer.sent.isEmpty && self.time.isSlept }
    }
    return peer
  }

  func start(open: Bool = true, sharing: Bool = false) async throws -> TestMediaPeer {
    try await ready(sharing: sharing)
    try await picture(1)
    try await probe()
    return try await openTrack(open: open)
  }

  func close() {
    session.close()
    lane.close()
  }
}
