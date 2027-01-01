import Foundation
import Synchronization
import Testing

@testable import YuyuKit

// MARK: - In-Memory Multiplexer Helper

/// Hands the peer what this side sends in the order it was sent, as the encrypted channel does.
private final class LinkedMuxTransport: StreamMuxTransport {
  private let targetMux = Mutex<StreamMux?>(nil)
  private let sentMessages = Mutex<[DataLaneControlMessage]>([])
  private let delivery = DispatchQueue(label: "LinkedMuxTransport")

  func attachPeer(_ mux: StreamMux) {
    targetMux.withLock { $0 = mux }
  }

  var sentControlMessages: [DataLaneControlMessage] {
    sentMessages.withLock { $0 }
  }

  func sendJson(_ message: DataLaneControlMessage) throws {
    sentMessages.withLock { $0.append(message) }
    guard let peer = targetMux.withLock({ $0 }) else { throw TransportError.closed }
    let encoded = message.json
    delivery.async {
      peer.handleJson(encoded)
    }
  }

  func sendBytes(stream: UInt32, data: Data) throws {
    guard let peer = targetMux.withLock({ $0 }) else { throw TransportError.closed }
    delivery.async {
      peer.handleBytes(stream: stream, data: data)
    }
  }
}

// MARK: - DataLane & StreamMux Tests

@Suite struct DataLaneAndStreamMuxTests {
  @Test func validatesDataLaneControlMessagesAndBounds() throws {
    let target = LaneTarget.plugin(pluginId: "sh.kettu.remote-desktop", channel: "rd/control")
    let open = DataLaneControlMessage.open(
      stream: 1,
      target: target,
      initWindow: 262_144,
      meta: ["viewerId": "rd_0123456789abcdef", "localCursor": .bool(true)]
    )
    #expect(DataLaneControlMessage(json: open.json) == open)

    let ackOk = DataLaneControlMessage.ackOk(stream: 1, initWindow: 524_288)
    #expect(DataLaneControlMessage(json: ackOk.json) == ackOk)

    let ackReject = DataLaneControlMessage.ackReject(
      stream: 3,
      error: ClientDataLane.officialRelayRestrictedError(p2pReason: .symmetricNat)
    )
    let parsedReject = try #require(DataLaneControlMessage(json: ackReject.json))
    if case .ackReject(let id, let err) = parsedReject {
      #expect(id == 3)
      #expect(err?.code == "restricted")
      #expect(err?.isOfficialRelayRestricted == true)
      #expect(err?.p2pReason == .symmetricNat)
    } else {
      Issue.record("Expected ackReject")
    }

    // Reject path traversal in pluginId/channel and invalid windows/meta
    #expect(!DataLaneValidation.isValidPluginId("../evil"))
    #expect(!DataLaneValidation.isValidChannelName("rd/../video"))
    #expect(!DataLaneValidation.isValidChannelName("rd/video/"))
    #expect(!DataLaneValidation.isValidWindow(0))
    #expect(!DataLaneValidation.isValidWindow(DataLaneConstants.maxStreamWindowBytes + 1))

    let oversizedMeta: JSONObject = ["blob": .string(String(repeating: "a", count: 17 * 1024))]
    #expect(!DataLaneValidation.isValidMeta(oversizedMeta))

    // Malformed `lane.ack` (ok=true without initWindow, or ok=false with initWindow) must fail
    #expect(DataLaneControlMessage(json: ["type": "lane.ack", "stream": 1, "ok": true]) == nil)
    #expect(DataLaneControlMessage(json: ["type": "lane.ack", "stream": 1, "ok": false, "initWindow": 1024]) == nil)
  }

  @Test func streamMuxFlowControlCreditReplenishmentAndHalfClose() async throws {
    let clientTransport = LinkedMuxTransport()
    let hostTransport = LinkedMuxTransport()

    let acceptedStreamBox = Mutex<MuxStream?>(nil)
    let hostMux = StreamMux(
      role: .responder,
      transport: hostTransport,
      defaultWindowBytes: 4096,
      creditThreshold: 0.25,
      onIncoming: { req in
        if case .plugin(_, let ch) = req.target, ch == "reject-me" {
          req.reject(HostRequestError(code: "restricted", message: "blocked"))
          return
        }
        let s = req.accept(initWindow: 4096)
        acceptedStreamBox.withLock { $0 = s }
      }
    )
    let clientMux = StreamMux(role: .initiator, transport: clientTransport, defaultWindowBytes: 4096)

    clientTransport.attachPeer(hostMux)
    hostTransport.attachPeer(clientMux)

    // 1. Rejected stream throws exact HostRequestError
    await #expect(throws: HostRequestError.self) {
      _ = try await clientMux.openStream(
        target: .plugin(pluginId: "sh.kettu.remote-desktop", channel: "reject-me"),
        initWindow: 4096
      )
    }

    // 2. Accepted stream allocates odd initiator ID (1 was rejected, next is 3)
    let clientStream = try await clientMux.openStream(
      target: .plugin(pluginId: "sh.kettu.remote-desktop", channel: "rd/video"),
      initWindow: 4096
    )
    #expect(clientStream.id == 3)
    #expect(DataLaneValidation.isInitiatorStreamId(clientStream.id))
    #expect(clientStream.sendCredit == 4096)

    let hostStream = try #require(acceptedStreamBox.withLock { $0 })

    // 3. Write 10 KiB (> 4 KiB window): writer must pause until host consumes and triggers `lane.credit`
    let payload = Data((0..<(10 * 1024)).map { UInt8($0 & 0xff) })
    let writeTask = Task {
      try await clientStream.write(payload)
      try await clientStream.end()
    }

    var received = Data()
    var sawEnd = false
    for await event in hostStream.events {
      switch event {
      case .data(let chunk):
        received.append(chunk)
        hostStream.consume(chunk.count)
      case .end:
        sawEnd = true
        try await hostStream.end()
      case .closed:
        break
      }
    }

    try await writeTask.value
    for await _ in clientStream.events {}
    #expect(sawEnd)
    #expect(received == payload)

    // Verify `lane.credit` messages were automatically emitted by hostStream.consume
    let creditsSent = hostTransport.sentControlMessages.filter {
      if case .credit = $0 { return true }
      return false
    }
    #expect(!creditsSent.isEmpty)
    #expect(clientMux.activeCount == 0)
    #expect(hostMux.activeCount == 0)
  }

  @Test func dataLaneRelayPolicyStrictlyEnforcesNoOfficial() {
    #expect(DataLaneRouteKind.lanDirect.satisfies(.noOfficial))
    #expect(DataLaneRouteKind.direct.satisfies(.noOfficial))
    #expect(DataLaneRouteKind.p2p.satisfies(.noOfficial))
    #expect(DataLaneRouteKind.ownRelay.satisfies(.noOfficial))
    #expect(!DataLaneRouteKind.officialRelay.satisfies(.noOfficial))
    #expect(!DataLaneRouteKind.mainRelay.satisfies(.noOfficial))
    #expect(DataLaneRouteKind.officialRelay.satisfies(.noMain))
    #expect(!DataLaneRouteKind.mainRelay.satisfies(.noMain))
    #expect(DataLaneRelayPolicy.any.stricter(with: .noOfficial) == .noOfficial)
    #expect(DataLaneRelayPolicy.noMain.stricter(with: .noOfficial) == .noOfficial)
  }
}

// MARK: - Binary Remote Desktop Framing & Immediate Ack Tests

@Suite struct RemoteDesktopBinaryProtocolTests {
  @MainActor @Test func firstOpenLeavesQualityToTheComputer() async throws {
    let suite = "desktop-quality-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func choice(_ host: String) -> RemoteDesktopQualityChoice {
      .init(instance: "official", account: "me", host: host, defaults: defaults)
    }
    let recorder = CallRecorder(["remoteDesktop.open": ["viewerId": "legacy"]])
    let client = RemoteDesktopClient(channel: recorder)
    for (target, auto) in [("A", false), ("B", false), ("A", true), ("B", false)] {
      let expected: JSONValue? = auto ? .string("auto") : .none
      let quality = choice(target)
      let desk = try RDMediaDesktop(params: .init(quality: quality.value), expensive: true)
      defer { desk.close() }
      try await desk.ready()
      let control = try #require(desk.control?.meta)
      #expect(control["quality"] == expected)
      #expect(desk.video?.meta?["maxBitrateBps"] == 4_000_000)
      #expect(desk.channels == ["rd/control", "rd/video"])
      #expect(!desk.messages.contains { $0["type"] == "session.setQuality" })

      _ = try await client.open(quality: quality.value)
      #expect(recorder.last?.params["quality"] == expected)
      if target == "A", expected == nil {
        for _ in 0..<2 {
          if quality.select(.auto) { desk.session.send(.sessionSetQuality(.auto)) }
        }
        try await waitForMedia { desk.messages.contains { $0["type"] == "session.setQuality" } }
        #expect(desk.messages.filter { $0["type"] == "session.setQuality" }.map { $0["quality"] } == ["auto"])
        #expect(desk.channels == ["rd/control", "rd/video"])
      }
    }
    #expect(recorder.requests.map(\.method) == Array(repeating: "remoteDesktop.open", count: 4))
  }

  @MainActor @Test func lateLegacyQualityReplyCannotReplaceANewerTap() async throws {
    actor Host: HostChannel {
      var sent: [String] = []
      var pending: CheckedContinuation<JSONValue, Never>?
      nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        #expect(method == "remoteDesktop.setQuality")
        let value = try #require(params["quality"]?.stringValue)
        sent.append(value)
        if value == "crisp" { return await withCheckedContinuation { pending = $0 } }
        return ["quality": "auto"]
      }
      func finish() { pending?.resume(returning: ["quality": "crisp"]) }
    }
    let host = Host()
    let client = RemoteDesktopClient(channel: host)
    let choice = RemoteDesktopQualityChoice(instance: "official", account: "me", host: "A", defaults: nil)
    #expect(choice.select(.crisp))
    let first = Task { await choice.send(.crisp, to: client, viewerId: "one") }
    try await waitFor { await host.sent == ["crisp"] }
    #expect(choice.select(.auto))
    await choice.send(.auto, to: client, viewerId: "one")
    await host.finish()
    await first.value
    #expect(choice.value == .auto)
    #expect(await host.sent == ["crisp", "auto"])
  }

  @Test func encodesAndDecodes24ByteBigEndianVideoHeaderAndSplitChunks() throws {
    let payload = Data([0x00, 0x00, 0x00, 0x04, 0x65, 0x88, 0x84, 0x21])
    let packet = RemoteDesktopVideoPacket(
      kind: .key,
      displayIndex: 2,
      cursorIncluded: false,
      hardwareEncoded: true,
      seq: 0x0102_0304,
      timestampUs: 0x0000_0192_AABB_CCDD,
      width: 2560,
      height: 1440,
      payload: payload
    )

    let encoded = try RemoteDesktopBinaryCodec.encodeVideoPacket(packet)
    #expect(encoded.count == 24 + payload.count)
    #expect(packet.wireByteCount == encoded.count)

    // Verify exact byte-by-byte Big-Endian header layout
    #expect(encoded[0] == 1)  // version = 1
    #expect(encoded[1] == 0x02)  // H264_KEY
    #expect(encoded[2] == 2)  // displayIndex
    #expect(encoded[3] == 0x02)  // hardwareEncoded=1, cursorIncluded=0
    #expect(Array(encoded[4..<8]) == [0x01, 0x02, 0x03, 0x04])  // seq u32 BE
    #expect(Array(encoded[8..<16]) == [0x00, 0x00, 0x01, 0x92, 0xAA, 0xBB, 0xCC, 0xDD])  // timestampUs u64 BE
    #expect(Array(encoded[16..<18]) == [0x0A, 0x00])  // width 2560 BE
    #expect(Array(encoded[18..<20]) == [0x05, 0xA0])  // height 1440 BE
    #expect(Array(encoded[20..<24]) == [0x00, 0x00, 0x00, 0x08])  // payloadLen 8 BE

    let single = try RemoteDesktopBinaryCodec.decodeVideoPacket(encoded)
    #expect(single == packet)

    // Streaming decoder: coalesce 2 packets and feed arbitrary 5-byte chunks
    let jpegPacket = RemoteDesktopVideoPacket(
      kind: .jpeg,
      displayIndex: 0,
      cursorIncluded: true,
      hardwareEncoded: false,
      seq: 0x0102_0305,
      timestampUs: 0x0000_0192_AABB_D000,
      width: 1280,
      height: 720,
      payload: Data([0xFF, 0xD8, 0xFF, 0xD9])
    )
    var wire = encoded
    wire.append(try RemoteDesktopBinaryCodec.encodeVideoPacket(jpegPacket))

    var decoder = RemoteDesktopVideoStreamDecoder()
    var decoded: [RemoteDesktopVideoPacket] = []
    var offset = 0
    while offset < wire.count {
      let end = min(offset + 5, wire.count)
      decoded.append(contentsOf: try decoder.push(wire.subdata(in: offset..<end)))
      offset = end
    }
    #expect(decoded == [packet, jpegPacket])

    // Reject malformed version, kind, and oversized payload
    var badVersion = encoded
    badVersion[0] = 2
    #expect(throws: RemoteDesktopBinaryError.invalidVersion(2)) {
      _ = try RemoteDesktopBinaryCodec.decodeVideoPacket(badVersion)
    }
    var badKind = encoded
    badKind[1] = 0x7F
    #expect(throws: RemoteDesktopBinaryError.invalidFrameKind(0x7F)) {
      _ = try RemoteDesktopBinaryCodec.decodeVideoPacket(badKind)
    }
    var badDisplay = encoded
    badDisplay[2] = 16
    #expect(throws: RemoteDesktopBinaryError.invalidDisplayIndex(16)) {
      _ = try RemoteDesktopBinaryCodec.decodeVideoPacket(badDisplay)
    }
  }

  @Test func encodesAndDecodesRdControlFramingAndAllMessages() throws {
    let outgoing: [RemoteDesktopViewerToHostControl] = [
      .input(.mouseMove(x: 0.25, y: 0.75)),
      .videoAck(seq: 42, recvAtUs: 1_234_567, bytes: 18_424, decodeMs: 4.5),
      .videoPause(paused: true),
      .videoRequestKeyframe,
      .sessionSetQuality(.crisp),
      .sessionSelectDisplay(displayIndex: 1),
      .sessionSetMode(.control),
      .sessionSetLocalCursor(localCursor: true),
      .sessionTakeOver,
      .sessionPing(id: 7, sentAtMs: 99_001),
    ]

    var wire = Data()
    for msg in outgoing {
      wire.append(try RemoteDesktopBinaryCodec.encodeControlMessage(msg.json))
    }

    var decoder = RemoteDesktopControlDecoder()
    var frames: [JSONValue] = []
    for byte in wire {
      frames.append(contentsOf: try decoder.push(Data([byte])))
    }
    #expect(frames.count == outgoing.count)
    #expect(frames[1]["type"]?.stringValue == "video.ack")
    #expect(frames[1]["recvAtUs"]?.intValue == 1_234_567)
    #expect(frames[1]["bytes"]?.intValue == 18_424)
    #expect(frames[7]["type"]?.stringValue == "session.setLocalCursor")
    #expect(frames[7]["localCursor"]?.boolValue == true)
    #expect(frames[9]["type"]?.stringValue == "session.ping")

    // Reject zero-length or > 65_536 length frames
    var badDecoder = RemoteDesktopControlDecoder()
    #expect(throws: RemoteDesktopBinaryError.invalidControlLength(0)) {
      _ = try badDecoder.push(Data([0, 0, 0, 0]))
    }
    var tooBigDecoder = RemoteDesktopControlDecoder()
    #expect(throws: RemoteDesktopBinaryError.invalidControlLength(65_537)) {
      _ = try tooBigDecoder.push(Data([0, 1, 0, 1]))
    }

    // Parse full Host -> Viewer `session.stats` (v1.1.0 schema) & `session.pong`
    let statsJson: JSONValue = [
      "type": "session.stats",
      "fps": 59.8,
      "bitrateBps": 6_400_000,
      "estimatedBandwidthBps": 14_500_000,
      "width": 2560,
      "height": 1440,
      "rttMs": 14.2,
      "minRttMs": 11.0,
      "queueDelayMs": 2.1,
      "decodeMs": 3.4,
      "inFlightFrames": 1,
      "inFlightBytes": 24_000,
      "droppedFrames": 0,
      "keyframesLastMinute": 2,
      "idrReasons": [
        "initial": 1,
        "reconfigure": 0,
        "viewerRequest": 1,
        "postEncodeDrop": 0,
      ],
      "timing": [
        "captureToEncodeMs": 1.2,
        "encodeMs": 3.8,
        "encodeToSendMs": 0.4,
        "sendMs": 0.6,
      ],
      "hardware": true,
      "localCursor": true,
    ]
    let parsedStats = try #require(RemoteDesktopHostToViewerControl(json: statsJson))
    if case .sessionStats(let stats) = parsedStats {
      #expect(stats.fps == 59.8)
      #expect(stats.estimatedBandwidthBps == 14_500_000)
      #expect(stats.idrReasons.viewerRequest == 1)
      #expect(stats.timing.encodeMs == 3.8)
      #expect(stats.hardware == true)
      #expect(stats.localCursor == true)
    } else {
      Issue.record("Expected sessionStats")
    }

    let pongJson: JSONValue = ["type": "session.pong", "id": 7, "sentAtMs": 99_001, "hostTimeMs": 99_009]
    #expect(
      RemoteDesktopHostToViewerControl(json: pongJson)
        == .sessionPong(id: 7, sentAtMs: 99_001, hostTimeMs: 99_009))
  }

  @Test func immediateReceiveAckDefersOnlyWhenDecoderQueueExceedsTwo() {
    var scheduler = RemoteDesktopReceiveAckScheduler(maxQueueDepth: 2)

    // Depth 0, 1, 2 -> immediate ack
    let a1 = scheduler.onPacketReceived(seq: 1, recvAtUs: 1000, bytes: 1024, decoderQueueDepth: 0)
    #expect(a1 == [.init(seq: 1, recvAtUs: 1000, bytes: 1024)])

    let a2 = scheduler.onPacketReceived(seq: 2, recvAtUs: 2000, bytes: 2048, decoderQueueDepth: 2)
    #expect(a2 == [.init(seq: 2, recvAtUs: 2000, bytes: 2048)])

    // Depth 3 (> 2) -> deferred
    let a3 = scheduler.onPacketReceived(seq: 3, recvAtUs: 3000, bytes: 3072, decoderQueueDepth: 3)
    #expect(a3.isEmpty)
    #expect(scheduler.deferredCount == 1)

    let a4 = scheduler.onPacketReceived(seq: 4, recvAtUs: 4000, bytes: 4096, decoderQueueDepth: 4)
    #expect(a4.isEmpty)
    #expect(scheduler.deferredCount == 2)

    // Still > 2 on drain check -> remains deferred
    #expect(scheduler.onDecoderQueueDrained(decoderQueueDepth: 3).isEmpty)

    // Drops to <= 2 -> flushes deferred acks in FIFO order
    let flushed = scheduler.onDecoderQueueDrained(decoderQueueDepth: 2)
    #expect(
      flushed == [
        .init(seq: 3, recvAtUs: 3000, bytes: 3072),
        .init(seq: 4, recvAtUs: 4000, bytes: 4096),
      ])
    #expect(scheduler.deferredCount == 0)
  }

  @Test func directLaneWaitsForAnAuthenticatedAddress() async throws {
    let host = TestHost()
    let device = NoiseKeyPair()
    await host.pair(device.publicKey)
    await host.offer(features: [dataLaneFeature])
    let first = DirectAddress(host: "192.168.1.10", port: 47123)
    let second = DirectAddress(host: "192.168.1.11", port: 47123)
    let (tcp, proxy) = MemoryTransport.pair()
    let (ready, signal) = AsyncStream.makeStream(of: Void.self)
    let drop = Task {
      _ = try await proxy.receive()
      proxy.close()
      signal.finish()
    }
    defer { drop.cancel() }
    let remote = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [first, second]),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { device },
      connect: { address in
        if address == first { return tcp }
        for await _ in ready {}
        try Task.checkCancellation()
        return await host.connect()
      })
    let lane = try await ClientDataLane.dial(via: remote)
    defer { lane.close() }
    #expect(lane.routeKind == .lanDirect)
    #expect(tcp.isClosed)
  }

  @Test func localNetworkDenialSurvivesOtherFailedAddresses() async throws {
    let first = DirectAddress(host: "192.168.1.20", port: 47123)
    let second = DirectAddress(host: "192.168.1.21", port: 47123)
    let relay = HostRelay(id: "0123456789abcdef0123456789abcdef", urls: [Relay.main])
    let host = KnownHost(name: "Studio", publicKey: NoiseKeyPair().publicKey, addresses: [first, second], relay: relay)
    let remote = RemoteChannel(
      host: host, client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { NoiseKeyPair() },
      connect: { address in
        throw address == first ? TransportError.localNetworkDenied : TransportError.closed
      })
    do {
      _ = try await ClientDataLane.dial(via: remote)
      Issue.record("Expected a restriction")
    } catch let error as HostRequestError {
      #expect(error.isOfficialRelayRestricted)
      #expect(error.dataLaneFailure?.direct == .localNetworkDenied)
      #expect(error.dataLaneFailure?.peer == .offline)
      #expect(error.dataLaneFailure?.relay == .unavailable)
      #expect(error.p2pReason == .closed)
    }
  }

  @Test func officialRelayBanIsStrictFailClosedWithZeroFallback() async throws {
    // Set up a mock host reachable ONLY over the official relay (`relay.kettu.sh`), no LAN, no P2P.
    let hostKey = NoiseKeyPair()
    let deviceKey = NoiseKeyPair()
    let relayDialCount = Mutex(0)
    let officialMain = "https://relay.kettu.sh"

    let fakeRelaySocket = RDOfficialRelayTestSocket(hostKey: hostKey, features: ["data-lane"])
    let relayAccess = RemoteChannel.RelayAccess(
      main: officialMain,
      token: { _ in "valid-token" },
      open: { _, _ in
        relayDialCount.withLock { $0 += 1 }
        return fakeRelaySocket
      }
    )
    let host = KnownHost(
      name: "Remote Mac",
      publicKey: hostKey.publicKey,
      addresses: [],
      relay: HostRelay(id: "0123456789abcdef0123456789abcdef", urls: [officialMain])
    )
    let channel = RemoteChannel(
      host: host,
      client: ClientInfo(version: "1.0.0", platform: "iOS 27.2"),
      deviceKey: { deviceKey },
      relay: relayAccess,
      peers: nil,
      connect: { _ in throw TransportError.closed }
    )

    // Wait for Control Lane to connect via the official relay
    let messages = channel.messages()
    for await msg in messages {
      if case .state(.connected) = msg { break }
    }
    let dialsAfterControlConnect = relayDialCount.withLock { $0 }
    #expect(dialsAfterControlConnect == 1)

    // Attempt to dial Remote Desktop Data Lane with `.noOfficial`: must NOT dial official relay again!
    do {
      _ = try await ClientDataLane.dial(via: channel, policy: .noOfficial)
      Issue.record("Expected officialRelayRestricted error")
    } catch let err as HostRequestError {
      #expect(err.code == "restricted")
      #expect(err.key == "remoteDesktop.officialRelayRestricted")
      #expect(err.isOfficialRelayRestricted)
      #expect(err.p2pReason == .unsupported)
    }

    // Confirm ZERO additional dials touched the official relay
    #expect(relayDialCount.withLock { $0 } == dialsAfterControlConnect)

    // Also verify `RemoteDesktopBinarySession.open` NEVER falls back to legacy RPC on official relay
    let session = RemoteDesktopBinarySession.open(via: channel)
    var sawRestrictedError = false
    var sawFallbackRpc = false
    for await event in session.events {
      switch event {
      case .error(let err):
        if err.isOfficialRelayRestricted { sawRestrictedError = true }
        #expect(err.dataLaneFailure?.direct == .noAddresses)
        #expect(err.dataLaneFailure?.peer == .unsupported)
        #expect(err.dataLaneFailure?.relay == .unavailable)
      case .fallbackRpc:
        sawFallbackRpc = true
      default:
        break
      }
    }
    #expect(sawRestrictedError)
    #expect(!sawFallbackRpc)
    #expect(relayDialCount.withLock { $0 } == dialsAfterControlConnect)

    await channel.stop()
  }
}

// MARK: - Minimal Fake Relay Socket Hosting Control Lane Handshake

private final class RDOfficialRelayTestSocket: RelaySocket {
  private let hostKey: NoiseKeyPair
  private let features: [String]
  private let inbox: AsyncStream<RelaySocketMessage>
  private let inboxCont: AsyncStream<RelaySocketMessage>.Continuation
  private let closed = Mutex(false)
  private let handshakeState = Mutex<(NoiseHandshake?, NoiseChannel?)>((nil, nil))

  init(hostKey: NoiseKeyPair, features: [String]) {
    self.hostKey = hostKey
    self.features = features
    (self.inbox, self.inboxCont) = AsyncStream.makeStream(of: RelaySocketMessage.self)
  }

  func open() async throws {}

  func drained(below limit: Int) async {}

  func send(_ message: RelaySocketMessage) {
    guard !closed.withLock({ $0 }) else { return }
    switch message {
    case .text:
      // Reply joined immediately on connect
      inboxCont.yield(.text(#"{"type":"joined"}"#))
    case .data(let frame):
      do {
        let reply: Data? = try handshakeState.withLock { state in
          if state.1 == nil {
            var hs = try NoiseHandshake(pattern: .ik, role: .responder(accept: { _ in true }), staticKey: hostKey)
            _ = try hs.readMessage(frame)
            let resp = try hs.writeMessage()
            state.1 = NoiseChannel(ciphers: try hs.split())
            return resp
          }
          guard var channel = state.1 else { return nil }
          // Each frame read moves the channel on, whatever it says.
          let message = try channel.open(frame)
          state.1 = channel
          if case .json(let value)? = message, value["type"]?.stringValue == "hello" {
            let welcome: JSONValue = [
              "type": "welcome",
              "protocol": 4,
              "host": ["name": "Remote Mac", "platform": "macOS", "version": "1.0.0"],
              "features": .array(features.map { .string($0) }),
              "terminal": true,
              "addresses": [],
            ]
            let frames = try channel.seal(.json(welcome))
            state.1 = channel
            return frames.first
          }
          return nil
        }
        if let reply { inboxCont.yield(.data(reply)) }
      } catch {
        close()
      }
    }
  }

  func receive() async throws -> RelaySocketMessage {
    for await msg in inbox {
      return msg
    }
    throw RelaySocketClosed(code: 1000)
  }

  func close() {
    let first = closed.withLock { flag -> Bool in
      guard !flag else { return false }
      flag = true
      return true
    }
    if first { inboxCont.finish() }
  }
}
