import Foundation
import Synchronization

@testable import YuyuKit

/// The computer's end of a viewer's own connection, whichever way it came: the handshake, the
/// welcome, then the viewer's two streams, with a picture once both are open.
final class FakeDesktop: Sendable {
  /// How far a viewer gets.
  enum Point: CaseIterable { case connected, controlled }

  private struct State {
    var lanes: [MemoryTransport] = []
    var silent: Set<ObjectIdentifier> = []
    var openings: [JSONObject] = []
    var controls: [MuxStream] = []
    var pictures: [MuxStream] = []
    var endsAt: Point?
    /// Whether that goes for the next viewer alone.
    var endsOne = false
    /// Whether the next viewer gets no answer at all.
    var ignoresOne = false
    var heard: [(viewer: JSONValue, message: JSONValue)] = []
  }

  private let key: NoiseKeyPair
  private let state = Mutex(State())

  init(key: NoiseKeyPair) { self.key = key }

  /// What each viewer opened `rd/control` with, in order.
  var openings: [JSONObject] { state.withLock { $0.openings } }
  /// What the viewers said on `rd/control`, in order, or one of them.
  var heard: [JSONValue] { state.withLock { $0.heard.map(\.message) } }
  func heard(from viewerId: String) -> [JSONValue] {
    state.withLock { $0.heard.filter { $0.viewer == .string(viewerId) }.map(\.message) }
  }
  /// How many viewers' connections are open now.
  var viewers: Int { state.withLock { $0.lanes.count { !$0.isClosed } } }
  var isWatched: Bool { viewers > 0 }

  /// The viewer's end of a new connection.
  func connect() -> any Transport {
    let (viewer, computer) = MemoryTransport.pair()
    let isIgnored = state.withLock { state in
      state.lanes.append(computer)
      defer { state.ignoresOne = false }
      return state.ignoresOne
    }
    if ends(at: .connected) { computer.close() } else if !isIgnored { Task { await serve(computer) } }
    return viewer
  }

  /// Ends every viewer's connection, as a host that gives them up with the session's own.
  func endAll() {
    for lane in state.withLock({ $0.lanes }) { lane.close() }
  }

  /// Closes every viewer's streams without a word and leaves their connections. A computer does as
  /// it ends them over a full one, where its last word waits for room and the close does not.
  func closeStreams() {
    for stream in state.withLock({ $0.pictures + $0.controls }) {
      stream.cancel(HostRequestError(code: "unavailable", message: "Closed: host_disconnected"))
    }
  }

  /// Says `message` on every viewer's `rd/control`.
  func say(_ message: JSONValue) async throws {
    for stream in state.withLock({ $0.controls }) {
      try await stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(message))
    }
  }

  /// Ends the viewers from now on once they get this far, or the next one alone.
  func endViewers(at point: Point, justOne: Bool = false) {
    state.withLock { ($0.endsAt, $0.endsOne) = (point, justOne) }
  }

  /// Does not even answer the next viewer.
  func silenceNext() { state.withLock { $0.ignoresOne = true } }

  /// Hears and says nothing more on the connections there are, which still look open.
  func silence() {
    state.withLock { state in
      for lane in state.lanes { state.silent.insert(ObjectIdentifier(lane)) }
    }
  }

  private func ends(at point: Point) -> Bool {
    state.withLock { state in
      guard state.endsAt == point else { return false }
      if state.endsOne { state.endsAt = nil }
      return true
    }
  }

  private func serve(_ transport: MemoryTransport) async {
    do {
      var handshake = try NoiseHandshake(
        pattern: .ik, role: .responder(accept: { _ in true }), staticKey: key)
      _ = try handshake.readMessage(try await transport.receive())
      try transport.send(try handshake.writeMessage())
      var channel = NoiseChannel(ciphers: try handshake.split())
      guard case .json(let hello)? = try channel.open(try await transport.receive()), hello["role"] == "data"
      else { return transport.close() }
      let welcome: JSONValue = [
        "type": "welcome", "protocol": 4,
        "host": ["name": "Studio", "platform": "darwin", "version": "0.2.0"],
        "features": [.string(dataLaneFeature), .string(rdRelayFeature)], "terminal": false, "addresses": [],
      ]
      for frame in try channel.seal(.json(welcome)) { try transport.send(frame) }
      let out = NoiseStreamMuxTransport(transport: transport, channel: channel)
      let mux = StreamMux(role: .responder, transport: out, onIncoming: { [self] in accept($0) })
      defer { mux.close(HostRequestError(code: "unavailable", message: "The viewer went.")) }
      while true {
        let frame = try await transport.receive()
        let message = try channel.open(frame)
        if state.withLock({ $0.silent.contains(ObjectIdentifier(transport)) }) { continue }
        switch message {
        case .json(let value)?:
          if value["type"] == "ping" { try out.sendRawJson(["type": "pong"]) } else { mux.handleJson(value) }
        case .bytes(let stream, let data)?: mux.handleBytes(stream: stream, data: data)
        case nil: continue
        }
      }
    } catch {
      transport.close()
    }
  }

  private func accept(_ request: MuxIncomingRequest) {
    guard case .plugin(_, let name) = request.target, let viewer = request.meta?["viewerId"] else {
      return request.reject()
    }
    let isPicture = name == RemoteDesktopBinaryConstants.videoChannel
    if isPicture, ends(at: .controlled) { return endAll() }
    let stream = request.accept()
    if isPicture {
      state.withLock { $0.pictures.append(stream) }
      Task { try await stream.write(RemoteDesktopBinaryCodec.encodeVideoPacket(Self.picture)) }
      return
    }
    state.withLock {
      $0.openings.append(request.meta ?? [:])
      $0.controls.append(stream)
    }
    Task {
      let ready: JSONValue = [
        "type": "session.ready", "viewerId": viewer, "mode": request.meta?["mode"] ?? .null, "displays": [],
        "activeDisplayIndex": 0, "codec": "h264", "hardware": true, "width": 1280, "height": 800,
      ]
      try await stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(ready))
      var decoder = RemoteDesktopControlDecoder()
      for await event in stream.events {
        guard case .data(let chunk) = event else { continue }
        stream.consume(chunk.count)
        let messages = try decoder.push(chunk)
        state.withLock { $0.heard += messages.map { (viewer, $0) } }
      }
    }
  }

  private static let picture = RemoteDesktopVideoPacket(
    kind: .key, displayIndex: 0, cursorIncluded: false, hardwareEncoded: true, seq: 1, timestampUs: 0,
    width: 1280, height: 800, payload: Data([1, 2, 3]))
}

/// A sponsor's node in the same process: it joins each viewer to the computer behind it, or refuses
/// it with one of its close codes.
final class FakeNode: Sendable {
  /// What a node may tell a viewer once the computer's end went, by which of the computer's
  /// connections goes first: the one it took the viewer on, or the one it signed in with.
  static let goneCodes = [1000, 4404]

  private struct State {
    var refusals: [Int] = []
    var isDown = false
    var reads = 0
    var sockets: [FakeNodeSocket] = []
  }

  private let desktop: FakeDesktop
  fileprivate let goneCode: Int
  private let state = Mutex(State())

  init(_ desktop: FakeDesktop, gone goneCode: Int) { (self.desktop, self.goneCode) = (desktop, goneCode) }

  /// How often a viewer opened a socket to it.
  var dials: Int { state.withLock { $0.sockets.count } }
  /// How often it was asked for anything at all.
  var requests: Int { state.withLock { $0.reads + $0.sockets.count } }
  /// Refuses the next viewers with these codes, in order.
  func refuse(_ codes: [Int]) { state.withLock { $0.refusals = codes } }
  func setDown(_ down: Bool) { state.withLock { $0.isDown = down } }
  /// Ends the last pair with `code`, or as a connection that broke.
  func close(_ code: Int?) { state.withLock { $0.sockets.last }?.end(code) }

  /// What a viewer's dial gets of the system here, by its account's clock.
  func system(now: @escaping @Sendable () -> Date) -> RDRelayDial.System {
    let info = RelayPin.PinnedHTTPResponse(
      statusCode: 200,
      body: Data(#"{"relay":"yuyu","protocol":1,"regions":[],"features":["relay-tokens","rd-relay-v1"]}"#.utf8))
    return RDRelayDial.System(
      now: now,
      get: { [self] _, _, _ in
        let isDown = state.withLock { state in
          state.reads += 1
          return state.isDown
        }
        if isDown { throw URLError(.cannotConnectToHost) }
        return info
      },
      socket: { [self] _, _ in
        let socket = FakeNodeSocket(self)
        state.withLock { $0.sockets.append(socket) }
        return socket
      })
  }

  fileprivate func join() -> Result<any Transport, RelaySocketClosed> {
    let refusal = state.withLock { $0.refusals.isEmpty ? nil : $0.refusals.removeFirst() }
    if let refusal { return .failure(RelaySocketClosed(code: refusal)) }
    return .success(desktop.connect())
  }
}

private final class FakeNodeSocket: RelaySocket {
  private let node: FakeNode
  private let peer = Mutex<(any Transport)?>(nil)
  private let inbox = AsyncThrowingStream<RelaySocketMessage, any Error>.makeStream()

  init(_ node: FakeNode) { self.node = node }

  func open() async throws {}

  func send(_ message: RelaySocketMessage) {
    switch message {
    case .data(let data): try? peer.withLock { $0 }?.send(data)
    case .text:
      // The first is the grant; later ones renew it.
      guard peer.withLock({ $0 == nil }) else { return }
      switch node.join() {
      case .failure(let refusal): inbox.continuation.finish(throwing: refusal)
      case .success(let computer):
        peer.withLock { $0 = computer }
        inbox.continuation.yield(.text(#"{"type":"joined"}"#))
        Task {
          while let data = try? await computer.receive() { inbox.continuation.yield(.data(data)) }
          // A node says the same of a computer that closes its end and of one that is gone.
          end(node.goneCode)
        }
      }
    }
  }

  func receive() async throws -> RelaySocketMessage {
    var messages = inbox.stream.makeAsyncIterator()
    guard let message = try await messages.next() else { throw RelaySocketClosed(code: nil) }
    return message
  }

  func drained(below limit: Int) async {}
  func close() { end(nil) }

  func end(_ code: Int?) {
    inbox.continuation.finish(throwing: RelaySocketClosed(code: code))
    peer.withLock { $0 }?.close()
  }
}

/// Peers in the same process, whose channels lead to the computer.
final class FakePeers: PeerSystem {
  /// What becomes of a punch: it is through as soon as the phone offers one, only once
  /// `letThrough()` was called, or never.
  enum Fate { case opens, hangs, fails }

  private struct State {
    var fate = Fate.opens
    var made: [FakePeer] = []
  }

  private let desktop: FakeDesktop
  private let state = Mutex(State())

  init(_ desktop: FakeDesktop) { self.desktop = desktop }

  /// How many punches there were, but for those that failed at once.
  var count: Int { state.withLock { $0.made.count } }
  /// How many of them are open, or may still be.
  var open: Int { state.withLock { $0.made }.count { !$0.connectionState.isTerminalFailure } }
  func punches(_ fate: Fate) { state.withLock { $0.fate = fate } }
  func letThrough() {
    for peer in state.withLock({ $0.made }) { peer.connect() }
  }
  /// Ends those there are, as when the network goes.
  func closeAll() {
    for peer in state.withLock({ $0.made }) { peer.fail() }
  }

  func stunServers() async -> [String] { [] }

  func createPeerConnection(iceServers: [String]) throws -> any PeerConnection {
    try state.withLock { state in
      if state.fate == .fails { throw TransportError.closed }
      let peer = FakePeer(desktop, hangs: state.fate == .hangs)
      state.made.append(peer)
      return peer
    }
  }
}

private final class FakePeer: PeerConnection {
  private struct State {
    var phase = PeerConnectionState.new
    var channels: [FakePeerChannel] = []
    var onOffer: (@Sendable (PeerSessionDescription) -> Void)?
    var onChange: (@Sendable (PeerConnectionState) -> Void)?
  }

  private static let offer = PeerSessionDescription(
    type: .offer,
    sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n")

  private let desktop: FakeDesktop
  private let hangs: Bool
  private let state = Mutex(State())

  init(_ desktop: FakeDesktop, hangs: Bool) { (self.desktop, self.hangs) = (desktop, hangs) }

  var connectionState: PeerConnectionState { state.withLock { $0.phase } }
  var iceConnectionState: PeerIceState { connectionState == .connected ? .connected : .new }
  var localDescription: PeerSessionDescription? { nil }

  func setCallbacks(
    onLocalDescription: (@Sendable (PeerSessionDescription) -> Void)?,
    onIceCandidate: (@Sendable (PeerIceCandidate) -> Void)?,
    onDataChannel: (@Sendable (any PeerDataChannel) -> Void)?,
    onConnectionStateChange: (@Sendable (PeerConnectionState) -> Void)?,
    onIceStateChange: (@Sendable (PeerIceState) -> Void)?
  ) {
    state.withLock { ($0.onOffer, $0.onChange) = (onLocalDescription, onConnectionStateChange) }
  }

  func createDataChannel(label: String, ordered: Bool) throws -> any PeerDataChannel {
    let channel = FakePeerChannel(label: label, desktop: desktop)
    let isConnected = state.withLock { state in
      state.channels.append(channel)
      return state.phase == .connected
    }
    if isConnected { channel.open() }
    return channel
  }

  func setLocalDescription(type: PeerSessionDescription.Kind) throws {
    state.withLock { $0.onOffer }?(Self.offer)
    if !hangs { connect() }
  }

  func connect() {
    let channels = state.withLock { state -> [FakePeerChannel] in
      guard state.phase == .new else { return [] }
      state.phase = .connected
      return state.channels
    }
    for channel in channels { channel.open() }
  }

  func setRemoteDescription(_ description: PeerSessionDescription) throws {}
  func addIceCandidate(_ candidate: PeerIceCandidate) throws {}
  func close() { end(.closed) }

  func fail() {
    end(.failed)
    state.withLock { $0.onChange }?(.failed)
  }

  private func end(_ phase: PeerConnectionState) {
    let channels = state.withLock { state in
      state.phase = phase
      return state.channels
    }
    for channel in channels { channel.close() }
  }
}

private final class FakePeerChannel: PeerDataChannel {
  private struct State {
    /// The computer's end, once it is open.
    var computer: (any Transport)?
    var isClosed = false
    var onOpen: (@Sendable () -> Void)?
    var onMessage: (@Sendable (Data) -> Void)?
    var onClose: (@Sendable () -> Void)?
  }

  let label: String
  private let desktop: FakeDesktop
  private let state = Mutex(State())

  init(label: String, desktop: FakeDesktop) {
    self.label = label
    self.desktop = desktop
  }

  var isOpen: Bool { state.withLock { $0.computer != nil && !$0.isClosed } }
  var isClosed: Bool { state.withLock { $0.isClosed } }
  var bufferedAmount: Int { 0 }
  func setBufferedAmountLowThreshold(_ bytes: Int) {}

  func setCallbacks(
    onOpen: (@Sendable () -> Void)?, onMessage: (@Sendable (Data) -> Void)?, onClose: (@Sendable () -> Void)?,
    onError: (@Sendable (String) -> Void)?, onBufferedAmountLow: (@Sendable () -> Void)?
  ) {
    state.withLock { ($0.onOpen, $0.onMessage, $0.onClose) = (onOpen, onMessage, onClose) }
  }

  /// The computer answers what it is sent alone, so nothing comes before somebody listens.
  func open() {
    let computer = desktop.connect()
    let onOpen = state.withLock { state in
      state.computer = computer
      return state.onOpen
    }
    Task { [weak self] in
      while let data = try? await computer.receive() { self?.state.withLock { $0.onMessage }?(data) }
      self?.close()
    }
    onOpen?()
  }

  func send(_ data: Data) throws { try state.withLock { $0.computer }?.send(data) }

  func close() {
    let (computer, onClose) = state.withLock { state in
      defer { state.isClosed = true }
      return (state.computer, state.isClosed ? nil : state.onClose)
    }
    computer?.close()
    onClose?()
  }
}
