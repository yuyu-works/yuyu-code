import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A host in the same process: the Noise IK responder, or the IKpsk1 one for its open pairing
/// code, the welcome, and requests answered as the host protocol does, over memory transports.
/// Each connection has its own channel, as on a real host; the one that says hello is the one the
/// tests talk on. Speaking version 2, it keeps each device's session through a drop: what it sends
/// is numbered and kept until acknowledged, and a hello that resumes the session gets again what
/// came after its count.
actor TestHost {
  enum Greeting: Sendable {
    case welcome
    case closing(ClosingReason)
  }

  /// What the owner answers when a device pairs with the code.
  enum Answer: Sendable {
    case add
    case approveThenClose(ClosingReason)
    case reject
    /// No answer until `confirm(_:)`.
    case wait
  }

  let key = NoiseKeyPair()
  private var devices: Set<Data> = []
  private var rollbackOwners: [Data: ObjectIdentifier] = [:]
  var trustedDevices: Int { devices.count }
  private var holdingAttach = false
  private var attachReply: (() throws -> Void)?
  func holdAttach() { holdingAttach = true }
  func releaseAttach() throws {
    holdingAttach = false
    try attachReply?()
    attachReply = nil
  }

  private var rollbackWriteFailed: Bool?
  func failRollback(writeFailed: Bool) { rollbackWriteFailed = writeFailed }
  private var ignoresRollback = false
  func ignoreRollback() { ignoresRollback = true }
  private(set) var hellos: [JSONValue] = []
  private(set) var requests: [JSONValue] = []
  private(set) var desktopPreparations: [JSONValue] = []
  /// Why it turns a desktop's viewer away; nil lets them in.
  private var desktopPrepareReason: String? = "account-limit"
  func setDesktopPrepareReason(_ reason: String?) { desktopPrepareReason = reason }
  /// Whether it is still busy with the viewers that ask.
  private var holdsDesktops = false
  func holdDesktops(_ held: Bool) { holdsDesktops = held }
  /// The viewers a device withdrew, each with how many hellos had come by then.
  private(set) var desktopCancels: [(viewerId: String?, hellos: Int)] = []
  private(set) var connections = 0
  /// First messages the host dropped: neither a paired device's nor the open code's.
  private(set) var refusals = 0
  /// What the host calls each device, by key.
  private(set) var deviceNames: [Data: String] = [:]
  var greeting = Greeting.welcome
  var addresses: [DirectAddress] = [DirectAddress(host: "192.168.1.20", port: 47123)]
  /// The relay its welcomes name, while it uses one.
  var relay: HostRelay?
  /// What the welcome offers, and whether it lets the device use the terminal.
  var features: [String] = []
  var daemon: JSONValue?
  var terminal = false
  /// Uploads the device opened and the host has not read yet.
  private(set) var uploads: [UInt32: Upload] = [:]
  /// The bytes of each upload a request read, by stream id.
  private(set) var uploaded: [UInt32: Data] = [:]
  /// Streams the device gave up, in order.
  private(set) var cancelled: [UInt32] = []
  private(set) var cancelledUploadSizes: [UInt32: Int] = [:]
  private(set) var uploadTrace: [UploadFrame] = []
  var maxUploads = 8
  /// The files `media.read` reads, by path.
  var media: [String: Data] = [:]
  /// Result streams wait after their first frame until `release()`.
  var holding = false
  private var held: [(stream: UInt32, rest: Data, transport: MemoryTransport)] = []
  private var waiting: [(request: JSONValue, transport: MemoryTransport)] = []
  private var nextStream: UInt32 = 2
  /// The newest protocol version the host speaks.
  var version = 1
  /// The host's name in its welcomes.
  var hostName = "Studio"
  /// The Kettu account the host is signed in to, which its welcomes name and its hellos must match.
  var account: String?
  /// What `notifications.get` and `notifications.set` answer, nil for a host that sends none.
  var notifications: JSONValue?
  /// Each device's session, by key.
  private var sessions: [Data: DeviceSession] = [:]
  private var tokens = 0
  /// What a device's `ack` and `pace` said, in order.
  private(set) var acks: [Int] = []
  private(set) var paces: [Int] = []
  /// While muted, what the host sends a session is kept for it, as if lost on the way.
  private var muted = false
  /// While deaf, what a device sends after the welcome is lost on the way, as if never read.
  private var deaf = false
  /// What was lost while deaf, in order.
  private(set) var unheard: [JSONValue] = []
  /// The `relay.prefer` messages a device sent.
  private(set) var prefers: [JSONValue] = []
  /// The `relay.prefer-sponsor` messages a device sent.
  private(set) var sponsorPrefers: [JSONValue] = []
  /// The pings and pongs a device sent.
  private(set) var pings = 0
  private(set) var pongs = 0
  private var sessionPing: (@Sendable () -> Void)?
  func onSessionPing(_ action: @escaping @Sendable () -> Void) { sessionPing = action }

  private(set) var trialPads: [Int] = []
  private(set) var triedOnSession = false
  private(set) var trialsByOrigin: [String: [Int]] = [:]
  private var backlog: Int?
  private var fullReplies: String?
  private var pausedReplies: String?
  private var pendingReplies: [(MemoryTransport, JSONValue)] = []

  func reportBacklog(_ ms: Int, fullReplies: String, pausing: String? = nil) {
    backlog = ms
    self.fullReplies = fullReplies
    pausedReplies = pausing
  }

  func releaseTrialReplies() throws {
    pausedReplies = nil
    for (transport, reply) in pendingReplies where !transport.isClosed {
      try transmit(.json(reply), on: transport)
    }
    pendingReplies.removeAll()
  }

  // Repeating a single character compresses to a few bytes in NoiseChannel.
  private static let padding: String = {
    var seed: UInt64 = 1
    let bytes: [UInt8] = (0..<PathTrial.maxPad).map { _ in
      seed = seed &* 6_364_136_223_846_793_005 &+ 1
      return UInt8(seed >> 56)
    }
    return Data(bytes).base64EncodedString()
  }()

  /// 回复 pong 前的人为延迟，用于测试慢 ping 触发路径比较的冷却间隔。
  private var pongDelay: Duration = .zero
  /// A connection the host stopped reading and writing, as a host that hangs.
  private var silenced: ObjectIdentifier?
  /// Sent on the connection that said hello last once a hello on another resumes its session, as
  /// what was on its way there when the device moved.
  private var late: JSONValue?
  /// With the `standby` feature: the connection kept beside the session's, and the counts of the
  /// device's `standby.promote` messages, in order.
  private var standbyConnection: MemoryTransport?
  private(set) var promotes: [Int] = []
  /// Optional custom responder for request methods not built into `TestHost`.
  var customAnswer:
    (@Sendable (_ method: String, _ params: JSONValue, _ connection: Int) -> Result<JSONValue, HostRequestError>?)?
  /// Answers sent as the text given, for what no `JSONValue` can hold, such as half an emoji.
  enum RawAnswer: Sendable {
    /// A `response` in one message, its result this text.
    case inline(String)
    /// A `response.stream` of these bytes, with the encoding its header names.
    case encoded(Data, String)
    /// A `response.stream` in parts of these bytes, each a message of its own.
    case streamed([Data], deflated: Bool = false)
    /// This text whole or, `split`, as a `response.stream` in two parts, with these messages before
    /// it, between its header and its end, and after it.
    case among(String, split: Bool, before: [JSONValue], during: [JSONValue], after: [JSONValue])
  }
  var rawAnswer: (@Sendable (_ method: String) -> RawAnswer?)?
  /// The next welcome is not sent, and its connection ends, as when it was lost on the way.
  private var losingWelcome = false

  // The desktop has taken over and rotated the resume token but its reply has not arrived.
  private var withholdMoveWelcome = false
  private(set) var withheldMoveWelcome = false
  func withholdNextMoveWelcome() { withholdMoveWelcome = true }

  /// A device's session, which outlives its connection.
  struct DeviceSession: Sendable {
    var version: Int
    var token = ""
    /// Sent and not acknowledged, numbered from 1.
    var outbox: [(seq: Int, message: NoiseChannel.Message)] = []
    var written = 0
    var acked = 0
    var lastRequest = 0
  }

  struct Upload: Sendable {
    var size: Int
    var data = Data()
    var ended = false
  }
  private var code: Data?
  private var answer = Answer.add
  private var asking: (transport: MemoryTransport, device: Data, name: String)?
  /// Handshake hash of the most recent IKpsk1 pairing handshake completed by this host.
  private(set) var lastPairingHandshakeHash: Data?
  private var channels: [ObjectIdentifier: NoiseChannel] = [:]
  /// The device key of each connection, and whether it is pairing.
  private var peers: [ObjectIdentifier: (device: Data, pairing: Bool)] = [:]
  private var current: MemoryTransport?

  func pair(_ device: Data) { devices.insert(device) }
  func signIn(_ account: String?) { self.account = account }
  func greet(_ greeting: Greeting) { self.greeting = greeting }
  func offer(features: [String], terminal: Bool = false, daemon: JSONValue? = nil) {
    self.features = features
    self.terminal = terminal
    self.daemon = daemon
  }
  func limitUploads(to count: Int) { maxUploads = count }
  func speak(_ version: Int) { self.version = version }
  func advertise(_ addresses: [DirectAddress]) { self.addresses = addresses }
  func delayPong(_ delay: Duration) { pongDelay = delay }
  func answerNotifications(_ state: JSONValue?) { notifications = state }
  func mute(_ muted: Bool) { self.muted = muted }
  func deafen(_ deaf: Bool) { self.deaf = deaf }
  /// The connection that said hello goes silent both ways; a new one works.
  func silence() { silenced = current.map(ObjectIdentifier.init) }
  /// Pings the device on the connection that said hello.
  func ping() throws {
    guard let current else { return }
    try transmit(.json(["type": "ping"]), on: current)
  }
  private func sendDelayedPong(on transport: MemoryTransport) throws {
    guard silenced != ObjectIdentifier(transport), !transport.isClosed else { return }
    try transmit(.json(["type": "pong"]), on: transport)
  }
  /// Ends every device session, as a host that restarted or stopped waiting.
  func forgetSessions() { sessions = [:] }
  func sendLate(_ value: JSONValue) { late = value }
  /// How many messages the host wrote on the session of the device that said hello last.
  var written: Int {
    guard let current, let device = peers[ObjectIdentifier(current)]?.device else { return 0 }
    return sessions[device]?.written ?? 0
  }
  func keep(media data: Data, at path: String) { media[path] = data }
  func hold() { holding = true }

  /// Sends the rest of each held stream and its end.
  func release() throws {
    holding = false
    let streams = held
    held = []
    for (stream, rest, transport) in streams where !cancelled.contains(stream) {
      // A resumed session goes on on its new connection.
      try sendStream(stream, rest, on: current ?? transport)
    }
  }

  /// Opens a pairing code with `secret`, for one device.
  func open(code secret: Data, answer: Answer = .add) {
    code = secret
    self.answer = answer
  }

  /// Whether the owner is being asked about a device now.
  var isAsking: Bool { asking != nil }

  /// The owner's answer to the device waiting for one.
  func confirm(_ add: Bool) throws {
    guard let (transport, device, name) = asking else { return }
    asking = nil
    if add {
      try added(device, name: name, on: transport)
    } else {
      code = nil
      try close(.rejected, on: transport)
    }
  }

  /// The owner renames the host, which tells the device that said hello.
  func renameHost(to name: JSONValue) throws {
    if let name = name.stringValue { hostName = name }
    try send(["type": "host.renamed", "name": name])
  }

  /// The owner renames the device of the connection that said hello.
  func rename(to name: String) throws {
    guard let current, let device = peers[ObjectIdentifier(current)]?.device else { return }
    deviceNames[device] = name
    try send(["type": "renamed", "name": .string(name)], on: current)
  }

  /// The device's end of a new connection, which this host answers.
  func connect() -> any Transport { connect(via: nil) }

  func connect(via origin: String?) -> any Transport {
    let (device, host) = MemoryTransport.pair()
    connections += 1
    Task { await serve(host, via: origin) }
    return device
  }

  /// Sends a JSON message on the connection that said hello.
  func send(_ value: JSONValue) throws {
    guard let current else { return }
    try send(value, on: current)
  }

  func startList(_ result: JSONValue) throws {
    guard let current, let id = requests.last?["id"] else { return }
    let data = try JSONEncoder().encode(result)
    let stream = takeStream()
    try send(["type": "response.stream", "id": id, "stream": .int(Int(stream)), "size": .int(data.count)])
    hold()
    try sendResult(stream, data, on: current)
    try send(["type": "event", "event": ["type": "test.partial"]])
  }

  func sendList(_ result: JSONValue, id: Int, tag: String) throws {
    guard let current else { return }
    let data = try RawDeflate.deflate(JSONEncoder().encode(result))
    let stream = takeStream()
    try send(
      [
        "type": "response.stream", "id": .int(id), "etag": .string(tag), "size": .int(data.count),
        "stream": .int(Int(stream)), "encoding": "deflate",
      ], on: current)
    try sendStream(stream, data, on: current)
  }

  /// Sends JSON messages one after another, at once.
  func send(_ values: [JSONValue]) throws {
    for value in values { try send(value) }
  }

  func drop() {
    current?.close()
    current = nil
  }

  /// Whether a connection is the session's standby now.
  var hasStandby: Bool { standbyConnection.map { !$0.isClosed } ?? false }

  /// Ends the standby connection, as a relay that went.
  func dropStandby() {
    standbyConnection?.close()
    standbyConnection = nil
  }

  private var keepsStandby: Bool { features.contains(standbyFeature) }

  func loseNextWelcome() { losingWelcome = true }
  func onRequest(
    _ handler: (
      @Sendable (_ method: String, _ params: JSONValue, _ connection: Int) -> Result<JSONValue, HostRequestError>?
    )?
  ) {
    customAnswer = handler
  }

  func answerRaw(_ handler: (@Sendable (_ method: String) -> RawAnswer?)?) { rawAnswer = handler }

  func close(_ reason: ClosingReason) throws {
    try send(["type": "closing", "reason": .string(reason.rawValue)])
    drop()
  }

  private func close(_ reason: ClosingReason, on transport: MemoryTransport) throws {
    try send(["type": "closing", "reason": .string(reason.rawValue)], on: transport)
    transport.close()
  }

  private func added(_ device: Data, name: String, on transport: MemoryTransport) throws {
    code = nil
    rollbackOwners[device] = devices.insert(device).inserted ? ObjectIdentifier(transport) : nil
    deviceNames[device] = name
    peers[ObjectIdentifier(transport)]?.pairing = false
    if case .approveThenClose(let reason) = answer { return try close(reason, on: transport) }
    try welcome(device, on: transport)
  }

  /// The welcome for the last hello: the device's session resumed when the hello names it and the
  /// host can go on from its count, else a new one.
  @discardableResult
  private func welcome(_ device: Data, on transport: MemoryTransport, promoted: Int? = nil) throws -> Bool {
    let hello = hellos.last ?? .null
    let version =
      promoted != nil
      ? sessions[device]?.version ?? 1 : min(self.version, hello["protocol"]?["max"]?.intValue ?? 1)
    let token = promoted != nil ? sessions[device]?.token : hello["resume"]?["token"]?.stringValue
    var resumed: Int?
    if version >= 2, let token, let received = promoted ?? hello["resume"]?["received"]?.intValue,
      var kept = sessions[device], kept.token == token, received >= kept.acked, received <= kept.written
    {
      kept.outbox.removeAll { $0.seq <= received }
      resumed = kept.lastRequest
      sessions[device] = kept
    } else {
      sessions[device] = DeviceSession(version: version)
    }
    tokens += 1
    sessions[device]!.token = "token-\(tokens)"
    let addresses = JSONValue.array(addresses.map { ["host": .string($0.host), "port": .int($0.port)] })
    let id = KnownHost(name: "", publicKey: device, addresses: []).id
    var welcome: JSONObject = [
      "type": "welcome", "protocol": .int(version),
      "host": ["name": .string(hostName), "platform": "darwin", "version": "0.2.0"],
      "features": .array(features.map(JSONValue.string)), "role": "owner",
      "device": ["id": .string(id), "name": .string(deviceNames[device] ?? "iPhone")],
      "terminal": .bool(terminal), "addresses": addresses,
    ]
    if let relay {
      var relayObject: JSONObject = [
        "id": .string(relay.id), "urls": .array(relay.urls.map(JSONValue.string)),
      ]
      if let pin = relay.pin { relayObject["pin"] = .string(pin) }
      if let own = relay.own {
        var ownObject: JSONObject = ["url": .string(own.url)]
        if let ownPin = own.pin { ownObject["pin"] = .string(ownPin) }
        if let ownId = own.id { ownObject["id"] = .string(ownId) }
        if let ownName = own.name { ownObject["name"] = .string(ownName) }
        relayObject["own"] = .object(ownObject)
      }
      if let owns = relay.owns {
        relayObject["owns"] = .array(
          owns.map { entry in
            var obj: JSONObject = ["url": .string(entry.url)]
            if let entryPin = entry.pin { obj["pin"] = .string(entryPin) }
            if let entryId = entry.id { obj["id"] = .string(entryId) }
            if let entryName = entry.name { obj["name"] = .string(entryName) }
            return .object(obj)
          })
      }
      if let groups = relay.groups {
        relayObject["groups"] = .array(groups.map { .string($0.rawValue) })
      }
      if let policy = relay.policy {
        relayObject["policy"] = [
          "mode": .string(policy.mode.rawValue),
          "order": .array(policy.order.map(JSONValue.string)),
        ]
      }
      welcome["relay"] = .object(relayObject)
    }
    if features.contains("list-etag") { welcome["listEpoch"] = "test" }
    if let account { welcome["account"] = .string(account) }
    if let daemon { welcome["daemon"] = daemon }
    if version >= 2 { welcome["resume"] = .string(sessions[device]!.token) }
    if let resumed { welcome["resumed"] = ["request": .int(resumed)] }
    if withholdMoveWelcome, promoted != nil || hello["resume"] != nil {
      withholdMoveWelcome = false
      withheldMoveWelcome = true
      return resumed != nil
    }
    if losingWelcome {
      losingWelcome = false
      transport.close()
      return resumed != nil
    }
    try transmit(.json(.object(welcome)), on: transport)
    // What the device did not receive follows the welcome.
    if resumed != nil {
      for (_, message) in sessions[device]!.outbox { try transmit(message, on: transport) }
    }
    return resumed != nil
  }

  private func send(_ value: JSONValue, on transport: MemoryTransport) throws {
    try record(.json(value), on: transport, counted: value["type"] != "closing")
  }

  /// Sends a message on a session's connection, numbered and kept from version 2 when `counted`;
  /// while muted, only kept.
  private func record(_ message: NoiseChannel.Message, on transport: MemoryTransport, counted: Bool = true) throws {
    if counted, let device = peers[ObjectIdentifier(transport)]?.device, let session = sessions[device],
      session.version >= 2
    {
      sessions[device]!.written += 1
      sessions[device]!.outbox.append((session.written + 1, message))
      if muted { return }
    }
    try transmit(message, on: transport)
  }

  private func transmit(_ message: NoiseChannel.Message, on transport: MemoryTransport) throws {
    if silenced == ObjectIdentifier(transport) { return }
    for frame in try channels[ObjectIdentifier(transport)]!.seal(message) { try transport.send(frame) }
  }

  /// The first message as a paired device's IK, then as IKpsk1 with the open code's secret.
  private func respond(to message: Data) -> (NoiseHandshake, pairing: Bool)? {
    let devices = devices
    func read(_ pattern: NoisePattern, psk: Data?, accept: @escaping @Sendable (Data) -> Bool) -> NoiseHandshake? {
      guard
        var handshake = try? NoiseHandshake(
          pattern: pattern, role: .responder(accept: accept), staticKey: key, psk: psk),
        (try? handshake.readMessage(message)) != nil
      else { return nil }
      return handshake
    }
    if let known = read(.ik, psk: nil, accept: { devices.contains($0) }) { return (known, false) }
    // A code held for a device takes no other until the owner answers.
    if let code, asking == nil, let pairing = read(.ikpsk1, psk: code, accept: { _ in true }) { return (pairing, true) }
    return nil
  }

  private func serve(_ transport: MemoryTransport, via origin: String?) async {
    let id = ObjectIdentifier(transport)
    do {
      guard let answer = respond(to: try await transport.receive()) else {
        refusals += 1
        return transport.close()
      }
      var handshake = answer.0
      peers[id] = (handshake.remoteStaticKey!, answer.pairing)
      try transport.send(try handshake.writeMessage())
      if answer.pairing { lastPairingHandshakeHash = try handshake.handshakeHash }
      channels[id] = NoiseChannel(ciphers: try handshake.split())
      while true {
        let frame = try await transport.receive()
        switch try channels[id]!.open(frame) {
        case .json(let value)?: try receive(value, on: transport, via: origin)
        case .bytes(let stream, let data)?:
          if !deaf {
            uploadTrace.append(.piece(stream, data.count))
            uploads[stream]?.data.append(data)
          }
        case nil: continue
        }
      }
    } catch {
      transport.close()
      channels[id] = nil
      peers[id] = nil
      if current === transport { current = nil }
      if standbyConnection === transport { standbyConnection = nil }
      // A device that leaves while the owner is asked frees the code.
      if asking?.transport === transport { asking = nil }
    }
  }

  private func receive(_ value: JSONValue, on transport: MemoryTransport, via origin: String?) throws {
    let peer = peers[ObjectIdentifier(transport)]!
    if silenced == ObjectIdentifier(transport) { return }
    if value["type"] != "hello" && deaf { return unheard.append(value) }
    switch value["type"]?.stringValue {
    case "ping":
      if let pad = value["pad"]?.intValue {
        trialPads.append(pad)
        if current === transport { triedOnSession = true }
        if let origin { trialsByOrigin[origin, default: []].append(pad) }
        let full = origin != nil && origin == fullReplies
        let payload = full ? String(Self.padding.prefix(pad)) : "x"
        let reply: JSONValue = ["type": "pong", "pad": .string(payload)]
        if let pausedReplies, origin == pausedReplies {
          pendingReplies.append((transport, reply))
          return
        }
        return try transmit(.json(reply), on: transport)
      }
      pings += 1
      if (sessions[peer.device]?.version ?? 1) >= 3 {
        if current === transport { sessionPing?() }
        if let backlog, current === transport {
          self.backlog = nil
          try transmit(.json(["type": "pong", "behind": .int(backlog)]), on: transport)
        } else if pongDelay > .zero {
          let delay = pongDelay
          Task { [weak self] in
            try? await Task.sleep(for: delay)
            try? await self?.sendDelayedPong(on: transport)
          }
        } else {
          try transmit(.json(["type": "pong"]), on: transport)
        }
      }
      return
    case "pong":
      pongs += 1
      return
    case "ack":
      let received = value["received"]?.intValue ?? -1
      acks.append(received)
      sessions[peer.device]?.acked = received
      sessions[peer.device]?.outbox.removeAll { $0.seq <= received }
      return
    case "pace":
      paces.append(value["ms"]?.intValue ?? -1)
      return
    case "rd.prepare":
      desktopPreparations.append(value)
      if holdsDesktops { return }
      var prepared = value.objectValue!
      prepared["type"] = "rd.prepared"
      if let desktopPrepareReason { prepared["reason"] = .string(desktopPrepareReason) }
      try send(.object(prepared), on: transport)
      return
    case "rd.cancel":
      desktopCancels.append((value["viewerId"]?.stringValue, hellos.count))
      return
    case "relay.prefer":
      prefers.append(value)
      return
    case "relay.prefer-sponsor":
      sponsorPrefers.append(value)
      return
    case "standby.promote":
      // The standby, or the session's own connection after a move that failed, takes it over.
      guard keepsStandby, transport === standbyConnection || transport === current,
        let received = value["received"]?.intValue
      else { return }
      promotes.append(received)
      if standbyConnection === transport { standbyConnection = nil }
      let previous = current
      current = transport
      // The old connection is gone before the new one gets its welcome.
      if let previous, previous !== transport { previous.close() }
      guard try welcome(peer.device, on: transport, promoted: received) else {
        sessions[peer.device] = nil
        return transport.close()
      }
      return
    case "request":
      if let id = value["id"]?.intValue, let last = sessions[peer.device]?.lastRequest {
        sessions[peer.device]?.lastRequest = max(last, id)
      }
    default: break
    }
    if value["type"] == "hello" {
      hellos.append(value)
      if keepsStandby, value["standby"] == "join" {
        // The connection joins as the standby, and the session stays where it is.
        guard let token = value["resume"]?["token"]?.stringValue, sessions[peer.device]?.token == token,
          current !== transport
        else { return transport.close() }
        if let before = standbyConnection, before !== transport { before.close() }
        standbyConnection = transport
        return try transmit(.json(["type": "standby"]), on: transport)
      }
      let previous = current
      if value["resume"] != nil, let late, let previous, previous !== transport {
        self.late = nil
        try send(late, on: previous)
      }
      current = transport
      if withholdMoveWelcome, value["resume"] != nil, let previous, previous !== transport { previous.close() }
      if case .closing(let reason) = greeting { return try close(reason) }
      if let account, let named = value["account"]?.stringValue, named != account {
        return try close(.otherAccount)
      }
      if keepsStandby, !peer.pairing, value["resume"] != nil {
        let resumed = try welcome(peer.device, on: transport)
        guard let previous, previous !== transport else { return }
        if resumed && value["standby"] == "keep" {
          if let before = standbyConnection, before !== previous { before.close() }
          standbyConnection = previous
          try transmit(.json(["type": "standby"]), on: previous)
        } else {
          previous.close()
        }
        return
      }
      guard peer.pairing else {
        try welcome(peer.device, on: transport)
        return
      }
      guard let name = value["device"]?["name"]?.stringValue else { return try close(.invalid) }
      switch answer {
      case .add, .approveThenClose: try added(peer.device, name: name, on: transport)
      case .reject:
        code = nil
        try close(.rejected)
      case .wait: asking = (transport, peer.device, name)
      }
      return
    }
    if value["type"] == "rename", let name = value["name"]?.stringValue {
      deviceNames[peer.device] = name
      return try send(["type": "renamed", "name": .string(name)], on: transport)
    }
    if let stream = value["stream"]?.intValue.flatMap(UInt32.init(exactly:)) {
      switch value["type"]?.stringValue {
      case "stream.open":
        uploadTrace.append(.open(stream))
        return try opened(stream, size: value["size"]?.intValue ?? -1, on: transport)
      case "stream.end":
        uploadTrace.append(.end(stream))
        uploads[stream]?.ended = true
        return try answerWaiting()
      case "stream.cancel":
        cancelled.append(stream)
        cancelledUploadSizes[stream] = uploads[stream]?.data.count
        uploads[stream] = nil
        return
      default: break
      }
    }
    requests.append(value)
    if let method = value["method"]?.stringValue { uploadTrace.append(.request(method)) }
    if !Self.uploadRefs(value["params"] ?? .null).isEmpty {
      waiting.append((value, transport))
      return try answerWaiting()
    }
    try answer(value, on: transport)
  }

  private func opened(_ stream: UInt32, size: Int, on transport: MemoryTransport) throws {
    let refusal: JSONValue? =
      size > ByteStreams.maxUpload
      ? ["code": "invalid_params", "message": "An upload is at most 20971520 bytes"]
      : uploads.count >= maxUploads ? ["code": "busy", "message": "A device may have at most 8 uploads at once"] : nil
    if let refusal {
      return try send(["type": "stream.cancel", "stream": .int(Int(stream)), "error": refusal], on: transport)
    }
    uploads[stream] = Upload(size: size)
  }

  /// Answers the requests whose uploads have all ended, and fails those naming one it lacks.
  private func answerWaiting() throws {
    let pending = waiting
    waiting = []
    for (request, transport) in pending {
      let named = Self.uploadRefs(request["params"] ?? .null)
      if named.contains(where: { uploads[$0] == nil }) {
        try send(
          [
            "type": "error", "id": request["id"] ?? .null,
            "error": ["code": "invalid_params", "message": "No such upload"],
          ],
          on: transport)
      } else if named.allSatisfy({ uploads[$0]?.ended == true }) {
        for stream in named { uploaded[stream] = uploads.removeValue(forKey: stream)?.data }
        try answer(request, on: transport)
      } else {
        waiting.append((request, transport))
      }
    }
  }

  private func answer(_ value: JSONValue, on transport: MemoryTransport) throws {
    let id = value["id"] ?? .null
    let params = value["params"] ?? .null
    if let method = value["method"]?.stringValue, let raw = rawAnswer?(method) {
      return try answer(raw, to: id, on: transport)
    }
    switch value["method"]?.stringValue {
    case "pairing.rollback" where features.contains("pairing-rollback-v2"):
      if ignoresRollback { return }
      if let rollbackWriteFailed {
        if rollbackWriteFailed { return try close(.unavailable, on: transport) }
        return try send(["type": "response", "id": id, "result": "unknown"], on: transport)
      }
      let session = ObjectIdentifier(transport)
      if let key = peers[session]?.device, rollbackOwners[key] == session {
        rollbackOwners[key] = nil
        devices.remove(key)
        try close(.removed, on: transport)
      } else {
        try send(["type": "response", "id": id, "result": "preserved"], on: transport)
      }
    case "account.attach" where features.contains(accountAttachFeature):
      if holdingAttach {
        attachReply = { try self.answer(value, on: transport) }
        return
      }
      try send(["type": "response", "id": id, "result": ["status": "attached"]], on: transport)
    case "echo": try send(["type": "response", "id": id, "result": params], on: transport)
    case "notifications.get", "notifications.set":
      guard let notifications else {
        return try send(
          [
            "type": "error", "id": id, "error": ["code": "unavailable", "message": "This host sends no notifications"],
          ],
          on: transport)
      }
      try send(["type": "response", "id": id, "result": notifications], on: transport)
    case "fail":
      try send(
        ["type": "error", "id": id, "error": ["code": "not_found", "message": "No such session"]], on: transport)
    case "attachments.add":
      let stream = Self.uploadRefs(params).first.flatMap { uploaded[$0] }
      let source = params["source"] ?? .null
      try send(
        [
          "type": "response", "id": id,
          "result": [
            "id": "a-1", "type": "image", "name": source["name"] ?? .null, "uri": .null,
            "mimeType": source["mimeType"] ?? .null, "size": .int(stream?.count ?? 0), "sent": .null,
            "thumb": params["thumb"] ?? .null, "blob": .null,
          ],
        ], on: transport)
    case "pattern.read":
      // Two binary values, each a stream of the pattern's bytes.
      let sizes = (params["sizes"].flatMap { try? $0.decode(as: [Int].self) }) ?? []
      let streams = sizes.map { _ in takeStream() }
      let refs = zip(streams, sizes).map { JSONValue.object(["$stream": .int(Int($0)), "size": .int($1)]) }
      try send(
        ["type": "response", "id": id, "result": ["mimeType": "image/png", "parts": .array(refs)]], on: transport)
      for (stream, size) in zip(streams, sizes) { try sendResult(stream, pattern(size), on: transport) }
    case "broken.read":
      let stream = takeStream()
      try send(
        ["type": "response", "id": id, "result": ["bytes": ["$stream": .int(Int(stream)), "size": 10]]], on: transport)
      try sendBytes(stream, pattern(4), on: transport)
      try send(
        [
          "type": "stream.cancel", "stream": .int(Int(stream)),
          "error": ["code": "internal", "message": "The file could not be read"],
        ], on: transport)
    case "media.read":
      guard let file = media[params["path"]?.stringValue ?? ""] else {
        return try send(["type": "response", "id": id, "result": ["kind": "not_found"]], on: transport)
      }
      let offset = params["offset"]?.intValue ?? 0
      guard offset >= 0, offset <= file.count else {
        return try send(
          [
            "type": "error", "id": id,
            "error": ["code": "invalid_params", "message": "offset is past the end of the file"],
          ],
          on: transport)
      }
      let part = file.dropFirst(offset).prefix(params["length"]?.intValue ?? file.count)
      let stream = takeStream()
      try send(
        [
          "type": "response", "id": id,
          "result": [
            "kind": "granted",
            "media": ["name": "clip.mp4", "kind": "video", "mimeType": "video/mp4", "size": .int(file.count)],
            "offset": .int(offset), "length": .int(part.count),
            "bytes": ["$stream": .int(Int(stream)), "size": .int(part.count)],
          ],
        ], on: transport)
      try sendResult(stream, Data(part), on: transport)
    case "terminals.list":
      guard terminal else {
        let error: JSONValue = ["code": "terminal_not_allowed", "message": "Devices may not use the terminal"]
        return try send(["type": "error", "id": id, "error": error], on: transport)
      }
      try send(["type": "response", "id": id, "result": []], on: transport)
    case "terminals.create":
      let info: JSONValue = [
        "id": "t-1", "projectPath": params["projectPath"] ?? .null, "shell": "zsh", "title": "zsh", "busy": false,
        "exitCode": .null, "createdAt": 1,
      ]
      try send(["type": "response", "id": id, "result": info], on: transport)
    case "terminals.attach": try send(["type": "response", "id": id, "result": ["replay": "% "]], on: transport)
    case "terminals.input", "terminals.ack", "terminals.resize", "terminals.kill":
      try send(["type": "response", "id": id, "result": .null], on: transport)
    case "streamed.deflate":
      let payload = try JSONEncoder().encode(params)
      let compressed = try RawDeflate.deflate(payload)
      let stream = takeStream()
      try send(
        [
          "type": "response.stream", "id": id,
          "stream": .int(Int(stream)), "size": .int(compressed.count), "encoding": "deflate",
        ], on: transport)
      try sendStream(stream, compressed, on: transport)
    case "streamed.plain":
      let payload = try JSONEncoder().encode(params)
      let stream = takeStream()
      try send(
        [
          "type": "response.stream", "id": id,
          "stream": .int(Int(stream)), "size": .int(payload.count),
        ], on: transport)
      try sendStream(stream, payload, on: transport)
    case "streamed.cancel":
      let stream = takeStream()
      try send(
        [
          "type": "response.stream", "id": id,
          "stream": .int(Int(stream)), "size": .int(1024), "encoding": "deflate",
        ], on: transport)
      try send(
        [
          "type": "stream.cancel", "stream": .int(Int(stream)),
          "error": ["code": "internal", "message": "Stream aborted"],
        ], on: transport)
    default:
      if let method = value["method"]?.stringValue, let outcome = customAnswer?(method, params, connections) {
        switch outcome {
        case .success(let result):
          try send(["type": "response", "id": id, "result": result], on: transport)
        case .failure(let error):
          try send(
            ["type": "error", "id": id, "error": ["code": .string(error.code), "message": .string(error.message)]],
            on: transport)
        }
      }
      break
    }
  }

  private func answer(_ raw: RawAnswer, to id: JSONValue, on transport: MemoryTransport) throws {
    switch raw {
    case .inline(let result):
      let json = Data(#"{"type":"response","id":\#(id.intValue ?? 0),"result":\#(result)}"#.utf8)
      let connection = ObjectIdentifier(transport)
      for frame in try channels[connection]!.seal(NoiseChannel.jsonKind, json) { try transport.send(frame) }
      // As `record` counts it, so a resumed session does not get it again.
      if let device = peers[connection]?.device { sessions[device]?.written += 1 }
    case .encoded(let data, let encoding):
      let stream = takeStream()
      try send(
        [
          "type": "response.stream", "id": id, "stream": .int(Int(stream)), "size": .int(data.count),
          "encoding": .string(encoding),
        ], on: transport)
      try sendStream(stream, data, on: transport)
    case .streamed(let parts, let deflated):
      let stream = takeStream()
      let sent = deflated ? [try RawDeflate.deflate(parts.reduce(Data(), +))] : parts
      var header: JSONObject = [
        "type": "response.stream", "id": id, "stream": .int(Int(stream)),
        "size": .int(sent.reduce(0) { $0 + $1.count }),
      ]
      if deflated { header["encoding"] = "deflate" }
      try send(.object(header), on: transport)
      for part in sent { try sendBytes(stream, part, on: transport) }
      try send(["type": "stream.end", "stream": .int(Int(stream))], on: transport)
    case .among(let result, let split, let before, let during, let after):
      for value in before { try send(value, on: transport) }
      if split {
        let data = Data(result.utf8)
        let stream = takeStream()
        try send(
          ["type": "response.stream", "id": id, "stream": .int(Int(stream)), "size": .int(data.count)], on: transport)
        try sendBytes(stream, Data(data.prefix(data.count / 2)), on: transport)
        for value in during { try send(value, on: transport) }
        try sendBytes(stream, Data(data.dropFirst(data.count / 2)), on: transport)
        try send(["type": "stream.end", "stream": .int(Int(stream))], on: transport)
      } else {
        try answer(.inline(result), to: id, on: transport)
        for value in during { try send(value, on: transport) }
      }
      for value in after { try send(value, on: transport) }
    }
  }

  private func takeStream() -> UInt32 {
    defer { nextStream += 2 }
    return nextStream
  }

  /// A result's stream: its bytes a frame at a time, then its end, or only its first frame while
  /// the host holds its streams.
  private func sendResult(_ stream: UInt32, _ data: Data, on transport: MemoryTransport) throws {
    if holding {
      let first = data.prefix(RemoteChannel.bytesPerFrame)
      try sendBytes(stream, Data(first), on: transport)
      held.append((stream, Data(data.dropFirst(first.count)), transport))
      return
    }
    try sendStream(stream, data, on: transport)
  }

  private func sendStream(_ stream: UInt32, _ data: Data, on transport: MemoryTransport) throws {
    try sendBytes(stream, data, on: transport)
    try send(["type": "stream.end", "stream": .int(Int(stream))], on: transport)
  }

  private func sendBytes(_ stream: UInt32, _ data: Data, on transport: MemoryTransport) throws {
    var offset = 0
    repeat {
      let end = min(offset + RemoteChannel.bytesPerFrame, data.count)
      try record(.bytes(stream: stream, data: data.subdata(in: offset..<end)), on: transport)
      offset = end
    } while offset < data.count
  }

  /// The uploads a request's params name, as `{"$stream": id}`.
  static func uploadRefs(_ value: JSONValue) -> [UInt32] {
    switch value {
    case .object(let object):
      if object.count == 1, let stream = object["$stream"]?.intValue.flatMap(UInt32.init(exactly:)) {
        return [stream]
      }
      return object.values.flatMap(uploadRefs)
    case .array(let items): return items.flatMap(uploadRefs)
    default: return []
    }
  }
}

/// Bytes that differ from one to the next, as the hosts' channel tests fill them.
func pattern(_ count: Int) -> Data {
  Data((0..<count).map { UInt8(truncatingIfNeeded: $0 * 31 + 7) })
}

/// The messages a channel yields, kept as they come.
final class Recorder: Sendable {
  private final class Messages: Sendable {
    let list = Mutex<[ChannelMessage]>([])
  }

  private let messages = Messages()
  private let task: Task<Void, Never>

  init(_ stream: AsyncStream<ChannelMessage>) {
    let messages = messages
    task = Task {
      for await message in stream { messages.list.withLock { $0.append(message) } }
    }
  }

  deinit { task.cancel() }

  private var all: [ChannelMessage] { messages.list.withLock { $0 } }

  var states: [ConnectionState] {
    all.compactMap { if case .state(let state) = $0 { state } else { nil } }
  }

  var closings: [ClosingReason] {
    all.compactMap { if case .closing(let reason) = $0 { reason } else { nil } }
  }

  var events: [JSONValue] {
    all.compactMap { if case .event(let event) = $0 { event } else { nil } }
  }

  var deviceNames: [String] {
    all.compactMap { if case .deviceName(let name) = $0 { name } else { nil } }
  }

  var features: [Set<String>] {
    all.compactMap { if case .features(let features) = $0 { features } else { nil } }
  }

  var terminal: [Bool] {
    all.compactMap { if case .terminal(let allowed) = $0 { allowed } else { nil } }
  }

  /// Everything the channel said, in order.
  var messagesSoFar: [ChannelMessage] { all }

  var restarted: [[String]] {
    all.compactMap { if case .terminalsRestarted(let ids) = $0 { ids } else { nil } }
  }

  /// The hosts the channel said it knows, in order.
  var hosts: [KnownHost] {
    all.compactMap { if case .host(let host) = $0 { host } else { nil } }
  }

  /// How the channel said it reaches the host, in order.
  var reaches: [HostReach] {
    all.compactMap { if case .reach(let reach) = $0 { reach } else { nil } }
  }

  var resumes: Int { all.filter { if case .resumed = $0 { true } else { false } }.count }
  var resyncs: Int { all.filter { if case .resync = $0 { true } else { false } }.count }

  var resyncTargets: [String: Int] {
    var targets: [String: Int] = [:]
    for case .resync(let id?, let seq?) in all { targets[id] = seq }
    return targets
  }

  /// The states, resumes and resyncs in the order they came.
  var order: [String] {
    all.compactMap {
      switch $0 {
      case .state(let state): "\(state)"
      case .resumed: "resumed"
      case .resync: "resync"
      default: nil
      }
    }
  }

  /// Waits until `condition` holds, for up to `limit` (default `patience`).
  func until(within limit: Duration = patience, _ condition: @Sendable (Recorder) -> Bool) async throws {
    let deadline = ContinuousClock.now + limit
    while !condition(self) {
      guard ContinuousClock.now < deadline else {
        Issue.record("Timed out; states \(states), closings \(closings)")
        return
      }
      try await Task.sleep(for: .milliseconds(5))
    }
  }
}

/// How long a test waits for what should come: long enough for a machine that stalls, and only a
/// test that fails waits it out.
let patience: Duration = .seconds(10)

func waitFor(within limit: Duration = patience, _ condition: @Sendable () async -> Bool) async throws {
  let deadline = ContinuousClock.now + limit
  while !(await condition()) {
    guard ContinuousClock.now < deadline else {
      Issue.record("Timed out")
      return
    }
    try await Task.sleep(for: .milliseconds(5))
  }
}

extension RemoteChannel {
  /// Compares the paths until the session moved to `reach`. The round trips it compares are real,
  /// so when the machine stalls during one, the faster path looks slow and the session stays. The
  /// next comparisons measure again, and the median leaves the stalled one out.
  func comparePaths(until reach: HostReach, _ recorder: Recorder) async throws {
    for _ in 0..<PathTimes.samples where recorder.reaches.last != reach {
      await comparePaths()
      // The recorder hears of a move a moment after it.
      let heard = ContinuousClock.now + .milliseconds(200)
      while recorder.reaches.last != reach, ContinuousClock.now < heard {
        try await Task.sleep(for: .milliseconds(5))
      }
    }
    try await recorder.until { $0.reaches.last == reach }
  }
}

var fastTiming: RemoteChannel.Timing {
  var timing = RemoteChannel.Timing()
  timing.attempt = .seconds(2)
  timing.reconnecting = .milliseconds(300)
  timing.backoff = .milliseconds(20)
  timing.maxBackoff = .milliseconds(80)
  // The paths are compared only when a test asks.
  timing.compareAfter = .seconds(60)
  // A path that answers late is slow, not failed, which would count against it for minutes.
  timing.probe = .seconds(2)
  return timing
}

struct Setup {
  let host = TestHost()
  let device = NoiseKeyPair()
  let store: KnownHostStore
  let known: KnownHost

  init(addresses: [DirectAddress] = [DirectAddress(host: "127.0.0.1", port: 47123)]) async {
    store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: "kettu-\(UUID()).json"))
    known = KnownHost(name: "Old name", publicKey: host.key.publicKey, addresses: addresses)
    // A restored channel starts with a previously paired host on disk.
    do { try store.save(known) } catch { Issue.record(error) }
    await host.pair(device.publicKey)
  }

  func channel(timing: RemoteChannel.Timing = fastTiming, connect: RemoteChannel.Connect? = nil) -> RemoteChannel {
    let host = host
    let device = device
    return RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device }, store: store,
      timing: timing,
      connect: connect ?? { address in
        // The welcome's LAN address is kept too; only the loopback one answers here.
        guard address.host == "127.0.0.1" else { throw TransportError.closed }
        return await host.connect()
      })
  }
}

private var shortSessionTiming: RemoteChannel.Timing {
  var timing = fastTiming
  timing.waitingQuiet = .milliseconds(30)
  timing.sessionOpen = .milliseconds(400)
  timing.sessionSnapshot = .milliseconds(300)
  return timing
}

@Suite struct ListRechecks {
  private let padding = JSONValue.string(String(repeating: "x", count: 2 * RemoteChannel.bytesPerFrame))

  @Test(arguments: [false, true])
  func routineRecheckRequiresConfirmation(negotiated: Bool) async throws {
    let setup = await Setup()
    await setup.host.speak(4)
    await setup.host.offer(features: negotiated ? ["list-etag"] : [])
    let channel = setup.channel()
    let client = HostClient(channel: channel)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    var routine: JSONObject = [
      "id": "r1", "name": "Review", "prompt": "Original", "agentId": "codex", "options": [],
      "trigger": ["kind": "schedule", "schedule": ["kind": "every", "minutes": 30, "from": 0]],
      "botId": "b1", "scope": ["level": "commands", "web": false],
      "timeLimitMinutes": 60, "enabled": true, "createdAt": 0, "updatedAt": 0, "checkedThrough": 0,
      "state": "on", "unseen": ["failed": 0, "ended": 0], "sessions": 0,
    ]
    let original = try JSONValue.object(routine).decode(as: Routine.self)
    let tag = JSONValue.string(String(repeating: "a", count: 64))
    if negotiated {
      let prime = Task { try await client.routines() }
      try await waitFor { await setup.host.requests.count == 1 }
      try await setup.host.send(["type": "response", "id": 1, "result": ["routines": [.object(routine)]], "etag": tag])
      _ = try await prime.value
    }
    let earlier = Task { try await client.routines() }
    let beforeRecheck = negotiated ? 2 : 1
    try await waitFor { await setup.host.requests.count == beforeRecheck }
    try await setup.host.startList(["routines": [.object(routine)], "padding": padding])
    try await recorder.until { !$0.events.isEmpty }
    routine["prompt"] = "Desktop edit"
    let changed: JSONValue = ["routines": [.object(routine)]]
    await setup.host.onRequest { method, _, _ in method == "routines.list" ? .success(changed) : nil }
    let recheck = Task { try await client.routines() }
    try await waitFor { await setup.host.requests.count == beforeRecheck + 1 }
    let reads = await setup.host.requests
    #expect(reads.count == beforeRecheck + 1)
    if negotiated {
      #expect(reads.last?["ifNoneMatch"] == tag)
    } else {
      #expect(reads.last?["ifNoneMatch"] == nil)
    }
    try await setup.host.send(["type": "event", "event": ["type": "routine.changed", "routine": .object(routine)]])
    try await setup.host.release()
    let first = try await earlier.value
    #expect(first.routines.first == original)
    let result = try await recheck.value
    let saved = try #require(result.routines.first)
    #expect(RoutineFieldEdit.compare(original: original.prompt, draft: "Phone edit", saved: saved.prompt) == .confirm)
    let stillMatches = saved.matchesFullAccessConfirmation(original)
    #expect(stillMatches == false)
    await channel.stop()
  }

  @Test(arguments: ["resume", "quietResume", "foreground", "legacy"])
  func listRefreshStartsANewRead(after boundary: String) async throws {
    let setup = await Setup()
    await setup.host.speak(4)
    if boundary != "legacy" { await setup.host.offer(features: ["list-etag"]) }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    if boundary == "quietResume" {
      await channel.setForeground(false)
      await channel.setForeground(true)
    }
    let earlier = Task { try await channel.request("bots.list", [:]) }
    try await waitFor { await setup.host.requests.count == 1 }
    try await setup.host.startList(["name": "old", "padding": padding])
    try await recorder.until { !$0.events.isEmpty }
    if boundary == "resume" || boundary == "quietResume" {
      await setup.host.drop()
      try await recorder.until { $0.features.count == 2 }
      #expect(recorder.features.last?.contains("list-etag") == true)
    } else if boundary == "foreground" {
      await channel.setForeground(false)
      await channel.setForeground(true)
    }
    await setup.host.onRequest { _, _, _ in .success(["name": "new"]) }
    let refresh = Task { try await channel.request("bots.list", [:]) }
    try await waitFor { await setup.host.requests.count == 2 }
    #expect(await setup.host.requests.count == 2)
    try await setup.host.release()
    #expect(try await earlier.value["name"] == "old")
    let refreshed = try await refresh.value
    #expect(refreshed["name"] == "new")
    #expect(recorder.resumes == (boundary == "resume" ? 1 : 0))
    await channel.stop()
  }
}

@Suite struct RemoteChannels {
  @Test func revalidatesListsAcrossReconnectAndSeparatesWrites() async throws {
    let setup = await Setup()
    await setup.host.offer(features: ["list-etag"])
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let tag = JSONValue.string(String(repeating: "a", count: 64))
    let pair = Task { await channel.requests([("bots.list", [:]), ("bots.list", [:])]) }
    try await waitFor { await !setup.host.requests.isEmpty }
    let first = await setup.host.requests
    #expect(first.count == 1)
    #expect(first.first?["ifNoneMatch"] == "")
    try await setup.host.send(["type": "response", "id": 1, "result": ["old"], "etag": tag])
    let values = try await pair.value.map { try $0.get() }
    #expect(values == [["old"], ["old"]])
    await setup.host.drop()
    try await recorder.until { $0.states.filter { $0 == .connected }.count >= 2 }
    let reading = Task { try await channel.request("bots.list", [:]) }
    try await waitFor { await setup.host.requests.count == 2 }
    let read = await setup.host.requests[1]
    #expect(read["ifNoneMatch"] == tag)
    let write = Task { try await channel.request("bots.update", [:]) }
    try await waitFor { await setup.host.requests.count == 3 }
    let update = await setup.host.requests[2]
    try await setup.host.send(["type": "response", "id": update["id"]!, "result": true])
    _ = try await write.value
    let refresh = Task { try await channel.request("bots.list", [:]) }
    try await waitFor { await setup.host.requests.count == 4 }
    let fresh = await setup.host.requests[3]
    try await setup.host.send(["type": "response", "id": read["id"]!, "etag": tag, "notModified": true])
    try await setup.host.send(["type": "response", "id": fresh["id"]!, "result": ["new"]])
    #expect(try await reading.value == ["old"])
    #expect(try await refresh.value == ["new"])
    await channel.stop()
  }

  @Test func sharesStreamedListsAndRetriesAMismatchedTag() async throws {
    let setup = await Setup()
    await setup.host.offer(features: ["list-etag"])
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let tag = String(repeating: "b", count: 64)
    let result: JSONValue = [.string(String(repeating: "x", count: 80_000))]
    let reads = Task { await channel.requests([("bots.list", [:]), ("bots.list", [:]), ("bots.list", [:])]) }
    try await waitFor { await !setup.host.requests.isEmpty }
    #expect(await setup.host.requests.count == 1)
    try await setup.host.sendList(result, id: 1, tag: tag)
    let values = try await reads.value.map { try $0.get() }
    #expect(values == [result, result, result])
    let next = Task { try await channel.request("bots.list", [:]) }
    try await waitFor { await setup.host.requests.count == 2 }
    #expect(await setup.host.requests.last?["ifNoneMatch"] == .string(tag))
    try await setup.host.send(["type": "response", "id": 2, "notModified": true, "etag": "different"])
    try await waitFor { await setup.host.requests.count == 3 }
    #expect(await setup.host.requests.last?["ifNoneMatch"] == nil)
    try await setup.host.send(["type": "response", "id": 3, "result": ["current"]])
    #expect(try await next.value == ["current"])
    await channel.stop()
  }

  @Test func forgetsListCopiesOnEpochOrAccountChangeAndEvictsLeastRecentlyUsed() throws {
    var lists = ListAnswers()
    let tag = String(repeating: "b", count: 64)
    func welcome(_ epoch: String) throws -> Welcome {
      try #require(
        Welcome(json: [
          "type": "welcome", "protocol": 4, "host": ["name": "test", "platform": "darwin", "version": "1"],
          "features": ["list-etag"], "listEpoch": .string(epoch),
        ]))
    }
    lists.welcome(try welcome("a"))
    func read(_ page: Int) -> ListAnswers.Read { lists.begin("usage.summary", ["page": .int(page)])! }
    for index in 1...3 {
      var entry = read(index)
      entry.etag = tag
      lists.save(entry, result: .string(String(repeating: "x", count: 1_500_000)))
      if index == 2 { _ = read(1) }
    }
    #expect(read(1).condition == tag)
    #expect(read(2).condition == "")
    let pending = read(3)
    lists.welcome(try welcome("b"))
    #expect(lists.restore(pending, tag: tag) == nil)
    #expect(read(1).condition == "")
    var late = read(3)
    late.etag = tag
    lists.clear()
    lists.save(late, result: ["late"])
    #expect(read(3).condition == "")
  }

  @Test(arguments: ["sessions.importBatch", "sessions.discoverImportable"])
  func expiresUnansweredImportRequestsWithoutDroppingTheConnection(method: String) async throws {
    let setup = await Setup()
    let channel = setup.channel(timing: shortSessionTiming)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let completion = Mutex<String?>(nil)
    let pending = Task {
      do {
        _ = try await channel.request(method, [:])
        completion.withLock { $0 = "unexpected" }
      } catch {
        completion.withLock { $0 = (error as? HostRequestError)?.code ?? "other" }
      }
    }
    try await waitFor { completion.withLock { $0 != nil } }
    #expect(completion.withLock { $0 } == "timeout")
    #expect(try await channel.request("echo", "live") == "live")
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
    await pending.value
  }

  @Test func expiresAnUnansweredOpenWhileTheConnectionAndResyncStayLive() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    let channel = setup.channel(timing: shortSessionTiming)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let client = HostClient(channel: channel)
    let completion = Mutex<String?>(nil)
    let opening = Task {
      do {
        _ = try await client.watchAndOpen("s-1")
        completion.withLock { $0 = "stale" }
      } catch {
        completion.withLock { $0 = (error as? HostRequestError)?.code ?? "other" }
      }
    }
    try await waitFor { await setup.host.requests.count == 2 }
    try await setup.host.send(["type": "response", "id": 1, "result": .null])
    try await setup.host.send(["type": "resync", "sessionId": "s-1", "seq": 2])
    try await recorder.until { $0.resyncTargets["s-1"] == 2 }
    #expect(try await channel.request("echo", "live") == "live")
    try await waitFor { completion.withLock { $0 != nil } }
    #expect(completion.withLock { $0 } == "timeout")

    let retry = Task { try await client.snapshot("s-1") }
    try await waitFor { await setup.host.requests.count == 4 }
    try await setup.host.send(["type": "response", "id": 2, "result": ["session": [:], "entries": [], "seq": 1]])
    try await setup.host.send(["type": "response", "id": 4, "result": ["session": [:], "entries": [], "seq": 2]])
    await opening.value
    #expect(try await retry.value.seq == 2)
    #expect(completion.withLock { $0 } == "timeout")
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
  }

  @Test func expiresAStalledSnapshotStreamAndCancelsItsDownload() async throws {
    let setup = await Setup()
    let channel = setup.channel(timing: shortSessionTiming)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let pending = Task { try await channel.request("sessions.snapshot", ["sessionId": "s-1"]) }
    try await waitFor { await setup.host.requests.count == 1 }
    try await setup.host.send(["type": "response.stream", "id": 1, "stream": 2, "size": 1024])
    try await waitFor { await setup.host.cancelled.contains(2) }
    try await setup.host.send(["type": "stream.end", "stream": 2])
    do {
      _ = try await pending.value
      Issue.record("Accepted an incomplete snapshot")
    } catch {
      #expect((error as? HostRequestError)?.code == "timeout")
    }
    #expect(try await channel.request("echo", "live") == "live")
    await channel.stop()
  }

  @Test func stopsTheAnswerToARequestGivenUpBeforeItsHeaderCame() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let reading = Task { try await channel.request("sessions.snapshot", ["sessionId": "s-1"]) }
    try await waitFor { await setup.host.requests.count == 1 }
    reading.cancel()
    await #expect(throws: CancellationError.self) { try await reading.value }
    #expect(await setup.host.cancelled.isEmpty)

    // The host had begun to answer before it could hear of that, and would send it whole.
    try await setup.host.send(["type": "response.stream", "id": 1, "stream": 2, "size": 100_000, "encoding": "deflate"])
    try await waitFor { await setup.host.cancelled == [2] }
    #expect(try await channel.request("echo", "live") == "live")
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
  }

  @Test func keepsTheTargetSequenceAndLegacyResync() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await setup.host.send(["type": "resync", "sessionId": "s-1", "seq": 2])
    try await setup.host.send(["type": "resync"])
    try await recorder.until { $0.resyncs == 2 }
    #expect(recorder.resyncTargets == ["s-1": 2])
    await channel.stop()
  }

  @Test func saysHelloThenCarriesRequestsErrorsAndEvents() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.states == [.connecting, .connected])
    #expect(
      await setup.host.hellos == [
        [
          "type": "hello", "protocol": ["min": 1, "max": 4],
          "client": ["kind": "ios", "version": "1.2.3", "platform": "ios"],
          "features": [
            "image-refs", "tool-digests", "tool-output-append", "response-stream", "data-lane", "computer-live-v1",
            "device-list-watch",
          ],
        ]
      ])

    #expect(try await channel.request("echo", ["sessionId": "s-1"]) == ["sessionId": "s-1"])
    await #expect(throws: HostRequestError(code: "not_found", message: "No such session")) {
      try await channel.request("fail", .null)
    }
    #expect(await setup.host.requests.map { $0["id"] } == [1, 2])
    #expect(await setup.host.requests[0]["type"] == "request")

    try await setup.host.send(["type": "event", "event": ["type": "session.removed", "sessionId": "s-1"]])
    try await recorder.until { !$0.events.isEmpty }
    #expect(recorder.events == [["type": "session.removed", "sessionId": "s-1"]])
    await channel.stop()
  }

  @Test func restoredWelcomeCannotInsertAForgottenComputer() async throws {
    let setup = await Setup()
    try setup.store.remove(setup.known.id)
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(setup.store.hosts.isEmpty)
    #expect(KnownHostStore(file: setup.store.file).hosts.isEmpty)
    await channel.stop()
  }

  @Test func keepsTheHostsNameAndAddressesForTheNextConnection() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let loopback = DirectAddress(host: "127.0.0.1", port: 47123)
    let kept = try #require(setup.store.hosts.first)
    #expect(kept.name == "Studio")
    #expect(kept.platform == "darwin")
    #expect(kept.version == "0.2.0")
    #expect(kept.addresses == [DirectAddress(host: "192.168.1.20", port: 47123), loopback])

    let moved = DirectAddress(host: "10.0.0.7", port: 47123)
    try await setup.host.send([
      "type": "addresses", "addresses": [["host": "10.0.0.7", "port": 47123], ["host": "", "port": 1]],
    ])
    try await waitFor { await channel.host.addresses.first == moved }
    #expect(setup.store.hosts.first?.addresses == [moved, loopback])
    #expect(KnownHostStore(file: setup.storeFile).hosts.first?.addresses == [moved, loopback])
    await channel.stop()
  }

  @Test func saysTheHostAfterEachWelcomeAndKeepsTheNameItIsRenamedTo() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.hosts.map(\.name) == ["Studio"])
    #expect(recorder.hosts.first?.platform == "darwin")
    #expect(recorder.hosts.first?.version == "0.2.0")

    try await setup.host.renameHost(to: "Mac Studio")
    try await recorder.until { $0.hosts.count == 2 }
    #expect(recorder.hosts.last?.name == "Mac Studio")
    #expect(await channel.host.name == "Mac Studio")
    #expect(KnownHostStore(file: setup.storeFile).hosts.first?.name == "Mac Studio")

    // The next welcome carries the name too.
    await setup.host.drop()
    try await recorder.until { $0.hosts.count == 3 }
    #expect(recorder.hosts.last?.name == "Mac Studio")
    await channel.stop()
  }

  @Test func ignoresAHostNameTheWelcomeCouldNotCarry() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    for refused: JSONValue in ["", .string(String(repeating: "x", count: 257)), 7, .null] {
      try await setup.host.send(["type": "host.renamed", "name": refused])
    }
    // 256 code units, as the hosts count a name: 128 characters outside the BMP.
    let longest = String(repeating: "\u{1F98A}", count: 128)
    try await setup.host.send(["type": "host.renamed", "name": .string(longest)])
    try await recorder.until { $0.hosts.count == 2 }
    #expect(recorder.hosts.map(\.name) == ["Studio", longest])
    await channel.stop()
  }

  @Test func triesEveryAddressAtOnceAndKeepsTheFirstHandshake() async throws {
    let addresses = ["hangs", "fails", "works"].map { DirectAddress(host: $0, port: 1) }
    let setup = await Setup(addresses: addresses)
    let host = setup.host
    let channel = setup.channel { address in
      switch address.host {
      case "hangs":
        try await Task.sleep(for: .seconds(60))
        throw TransportError.closed
      case "fails": throw TransportError.closed
      default: return await host.connect()
      }
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let connections = await host.connections
    #expect(connections == 1)
    #expect(await host.hellos.count == 1)
    await channel.stop()
  }

  @Test func showsAnUnknownDeviceAsUnreachableAndRefusesRequests() async throws {
    let setup = await Setup()
    let stranger = RemoteChannel(
      host: setup.known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { NoiseKeyPair() },
      timing: fastTiming, connect: { [host = setup.host] _ in await host.connect() })
    let recorder = Recorder(stranger.messages())
    try await recorder.until { $0.states.last == .unreachable }
    await #expect(throws: HostRequestError.self) { try await stranger.request("echo", .null) }
    #expect(await setup.host.hellos.isEmpty)
    await stranger.stop()
  }

  @Test(arguments: ClosingReason.allCases)
  func passesOnWhyTheHostClosed(reason: ClosingReason) async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await setup.host.close(reason)
    try await recorder.until { !$0.closings.isEmpty }
    #expect(recorder.closings == [reason])
    if reason.reconnects {
      try await recorder.until { $0.states.count == 4 }
      #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
      let connections = await setup.host.connections
      #expect(connections == 2)
    } else {
      try await recorder.until { $0.states.last == .unreachable }
      try await Task.sleep(for: .milliseconds(150))
      #expect(recorder.states == [.connecting, .connected, .unreachable])
      let connections = await setup.host.connections
      #expect(connections == 1)
      await #expect(throws: HostRequestError.self) { try await channel.request("echo", .null) }
    }
    await channel.stop()
  }

  @Test func passesOnAClosingInPlaceOfTheWelcome() async throws {
    let setup = await Setup()
    await setup.host.greet(.closing(.updateClient))
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .unreachable }
    #expect(recorder.closings == [.updateClient])
    try await Task.sleep(for: .milliseconds(150))
    let connections = await setup.host.connections
    #expect(connections == 1)
    await channel.stop()
  }

  @Test func keepsAHostThatSaysAtTheHandshakeItRemovedThisDeviceAsRemoved() async throws {
    let setup = await Setup()
    try setup.store.save(setup.known)
    await setup.host.greet(.closing(.removed))
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .unreachable }
    #expect(recorder.closings == [.removed])
    #expect(setup.store.hosts.map(\.wasRemoved) == [true])
    #expect(KnownHostStore(file: setup.storeFile).hosts.map(\.wasRemoved) == [true])
    await channel.stop()
  }

  @Test func keepsAHostThatRemovesThisDeviceWhileConnectedAsRemoved() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(setup.store.hosts.map(\.wasRemoved) == [false])
    try await setup.host.close(.removed)
    try await recorder.until { $0.states.last == .unreachable }
    #expect(KnownHostStore(file: setup.storeFile).hosts.map(\.wasRemoved) == [true])
    await channel.stop()
  }

  @Test func doesNotDialAHostThatRemovedThisDevice() async throws {
    let setup = await Setup()
    var removed = setup.known
    removed.wasRemoved = true
    let host = setup.host
    let dials = Mutex(0)
    let channel = RemoteChannel(
      host: removed, client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { [device = setup.device] in device },
      store: setup.store, timing: fastTiming,
      connect: { _ in
        dials.withLock { $0 += 1 }
        return await host.connect()
      })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .unreachable }
    #expect(recorder.closings == [.removed])
    try await Task.sleep(for: .milliseconds(150))
    #expect(recorder.states == [.connecting, .unreachable])
    #expect(dials.withLock { $0 } == 0)
    await #expect(throws: HostRequestError.self) { try await channel.request("echo", .null) }
    await channel.stop()
  }

  @Test func passesOnWhichTerminalsEndedWhenTheTerminalHostRestarts() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await setup.host.send(["type": "terminals.restarted", "ids": ["t-1", "t-2"]])
    try await setup.host.send(["type": "terminals.restarted", "ids": []])
    try await recorder.until { $0.restarted.count == 2 }
    #expect(recorder.restarted == [["t-1", "t-2"], []])
    #expect(recorder.states == [.connecting, .connected])
    #expect(try await channel.request("echo", 1) == 1)
    await channel.stop()
  }

  @Test func reconnectReplaysOnlyTheFailureThatWasTapped() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    await setup.host.speak(2)
    await setup.host.onRequest { _, _, _ in .success("skipped") }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    await setup.host.deafen(true)
    let pending = Task {
      try await HostClient(channel: channel).retry(
        "s", switchingTo: "backup", failure: .failure(noticeId: "card", turnId: "turn-a"))
    }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == "sessions.retry" } }
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    let accepted = try await pending.value
    #expect(!accepted)
    let writes = await setup.host.requests.filter { $0["method"] == "sessions.retry" }
    #expect(writes.count == 1)
    #expect(writes.first?["params"]?["failure"] == ["noticeId": "card", "turnId": "turn-a"])
    #expect(writes.first?["params"]?["switchAgent"]?["agentId"] == "backup")
    await channel.stop()
  }

  @Test func resumeKeepsReadRemovalsButRequiresConfirmationForUnreadOnes() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    await setup.host.speak(2)
    await setup.host.onRequest { _, _, _ in .success(.null) }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let client = HostClient(channel: channel)
    await setup.host.mute(true)
    let read = Task { try await client.removeAgent("first", trash: false) }
    try await waitFor { await setup.host.requests.contains { $0["method"] == "settings.removeAgent" } }
    await setup.host.deafen(true)
    let unread = Task { try await client.removeAgent("second", trash: false) }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == "settings.removeAgent" } }
    let other = Task { try await channel.request("echo", "other") }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == "echo" } }
    await setup.host.mute(false)
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    try await read.value
    do {
      try await unread.value
      Issue.record("The second removal was replayed")
    } catch let error as HostRequestError {
      #expect(error.code == "stale")
    }
    #expect(try await other.value == "other")
    let removals = await setup.host.requests.filter { $0["method"] == "settings.removeAgent" }
    #expect(removals.count == 1)
    #expect(removals.first?["params"]?["agentId"] == "first")
    await channel.stop()
  }

  @Test(arguments: [false, true])
  func resumeDoesNotRestoreSshExecutionAfterItWasRevoked(adding: Bool) async throws {
    let read: JSONValue = adding ? [] : [["kind": "ssh", "serverId": "s", "level": "read"]]
    let exec: JSONValue = [["kind": "ssh", "serverId": "s", "level": "exec"]]
    try await checkResumedEdit(
      "bots.update",
      widen: ["botId": "bot", "baseGrants": read, "changes": ["grants": exec]],
      narrow: ["botId": "bot", "baseGrants": exec, "changes": ["grants": read]])
  }

  @Test func resumeDoesNotEnableAnAccountDisabledAgain() async throws {
    try await checkResumedEdit(
      "settings.update",
      widen: ["disabledAgentIds": ["a"], "patch": ["disabledAgents": ["b"]]],
      narrow: ["disabledAgentIds": ["a"], "patch": ["disabledAgents": ["a", "b"]]])
  }

  private func checkResumedEdit(_ method: String, widen: JSONValue, narrow: JSONValue) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    await setup.host.speak(2)
    let history = Mutex([narrow])
    await setup.host.onRequest { _, params, _ in
      history.withLock { $0.append(params) }
      return .success(.null)
    }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    await setup.host.mute(true)
    let read = Task { try await channel.request(method, widen) }
    try await waitFor { history.withLock { $0.last == widen } }
    await setup.host.deafen(true)
    let unread = Task { try await channel.request(method, widen) }
    try await waitFor { await setup.host.unheard.contains { $0["params"] == widen } }
    // Another device restored the original state before this connection resumed.
    history.withLock { $0.append(narrow) }
    let tightening = Task { try await channel.request(method, narrow) }
    try await waitFor { await setup.host.unheard.contains { $0["params"] == narrow } }
    await setup.host.mute(false)
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    _ = try await read.value
    _ = try await tightening.value
    do {
      _ = try await unread.value
      Issue.record("A stale permission increase was replayed")
    } catch let error as HostRequestError {
      #expect(error.code == "stale")
    }
    #expect(history.withLock { $0 } == [narrow, widen, narrow, narrow])
    await channel.stop()
  }

  @Test func failsRequestsInFlightWhenTheConnectionDropsThenReconnects() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let pending = Task { try await channel.request("never", .null) }
    try await waitFor { await !setup.host.requests.isEmpty }
    await setup.host.drop()
    await #expect(throws: HostRequestError(code: "host_restarted", message: "The connection to the host dropped.")) {
      try await pending.value
    }
    try await recorder.until { $0.states.count == 4 }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    #expect(try await channel.request("echo", 7) == 7)
    await channel.stop()
  }

  @Test func sendsABatchInItsOrderAndAnswersEachCall() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let results = await channel.requests([("echo", "a"), ("fail", .null), ("echo", "c")])
    #expect(try results[0].get() == "a")
    #expect(throws: HostRequestError(code: "not_found", message: "No such session")) { try results[1].get() }
    #expect(try results[2].get() == "c")
    #expect(await setup.host.requests.map { $0["method"] } == ["echo", "fail", "echo"])
    #expect(await setup.host.requests.map { $0["id"] } == [1, 2, 3])
    await channel.stop()
  }

  @Test func endsAConnectionThatStallsUnderARequestWithinSeconds() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    var timing = fastTiming
    timing.waitingQuiet = .milliseconds(50)
    timing.waitingAnswer = .milliseconds(80)
    let channel = setup.channel(timing: timing)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    await setup.host.silence()
    let started = ContinuousClock.now
    let pending = Task { try await channel.request("echo", "stalled") }
    // The idle check alone would wait out its 10 s quiet spell and 5 s answer.
    try await waitFor { await setup.host.connections == 2 }
    #expect(ContinuousClock.now - started < .seconds(2))
    pending.cancel()
    await channel.stop()
  }

  @Test func aCancelledCallWaitingForTheFirstConnectionNeverReachesTheHost() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    let channel = setup.channel { _ in
      await gate.pass()
      return await setup.host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await waitFor { gate.held == 1 }
    let pending = Task { try await channel.request("echo", "cancelled") }
    try await waitFor { await channel.queuedRequestCount == 1 }
    pending.cancel()
    gate.open()
    try await recorder.until { $0.states.last == .connected }
    await #expect(throws: CancellationError.self) { try await pending.value }
    #expect(try await channel.request("echo", "kept") == "kept")
    #expect(await setup.host.requests.map { $0["params"] } == ["kept"])
    await channel.stop()
  }

  @Test func cancellingAfterTheHostReadTheCallStillCollectsItsReceiptOnResume() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    await setup.host.speak(2)
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    await setup.host.mute(true)
    let pending = Task { try await channel.request("echo", "read") }
    try await waitFor { await setup.host.requests.count == 1 }
    pending.cancel()
    await setup.host.mute(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    #expect(try await pending.value == "read")
    #expect(await setup.host.requests.count == 1)
    await channel.stop()
  }

  @Test func sendsRequestsMadeWhileConnectingOnceConnected() async throws {
    let setup = await Setup()
    let host = setup.host
    let channel = setup.channel { _ in
      try await Task.sleep(for: .milliseconds(100))
      return await host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await Task.sleep(for: .milliseconds(10))
    #expect(try await channel.request("echo", "early") == "early")
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
  }

  @Test func turnsUnreachableWhenReconnectingTakesTooLong() async throws {
    let setup = await Setup()
    let host = setup.host
    let accepting = Mutex(true)
    let channel = setup.channel { _ in
      guard accepting.withLock({ $0 }) else { throw TransportError.closed }
      return await host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    accepting.withLock { $0 = false }
    await host.drop()
    try await recorder.until { $0.states.last == .unreachable }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .unreachable])
    await #expect(throws: HostRequestError.self) { try await channel.request("echo", .null) }

    accepting.withLock { $0 = true }
    try await recorder.until { $0.states.last == .connected }
    await channel.stop()
  }

  @Test func reconnectsInTheForegroundOnly() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    await channel.setForeground(false)
    await setup.host.drop()
    try await recorder.until { $0.states.last == .reconnecting }
    try await Task.sleep(for: .milliseconds(150))
    let connections = await setup.host.connections
    #expect(connections == 1)

    await channel.setForeground(true)
    try await recorder.until { $0.states.last == .connected }
    let reconnected = await setup.host.connections
    #expect(reconnected == 2)
    await channel.stop()
  }

  @Test func tellsWhenItDialsWhileTheStateStillSaysHowTheLastTryEnded() async throws {
    let setup = await Setup()
    let host = setup.host
    let tries = Mutex(0)
    let (gate, open) = AsyncStream.makeStream(of: Void.self)
    var timing = fastTiming
    timing.backoff = .seconds(30)
    timing.maxBackoff = .seconds(30)
    let channel = setup.channel(timing: timing) { _ in
      let isFirst = tries.withLock { tries in
        tries += 1
        return tries == 1
      }
      if isFirst { throw TransportError.closed }
      for await _ in gate {}
      return await host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .unreachable }
    let pause = try #require(await channel.timeToDial)
    #expect(pause > .seconds(20) && pause <= .seconds(30))

    await channel.setForeground(false)
    await channel.setForeground(true)
    try await waitFor { tries.withLock { $0 } == 2 }
    #expect(await channel.timeToDial == .zero)
    #expect(recorder.states == [.connecting, .unreachable])
    open.finish()
    try await recorder.until { $0.states.last == .connected }
    #expect(await channel.timeToDial == .zero)
    await channel.stop()
  }

  /// A channel to a host of version 3 that left the foreground and stayed away past the host's
  /// silence limit, its connection silent the while, as a suspended app's is.
  private func awayPastTheHostsSilence(
    _ setup: Setup, connect: RemoteChannel.Connect? = nil
  ) async throws -> (RemoteChannel, Recorder) {
    await setup.host.speak(3)
    var timing = fastTiming
    timing.hostSilence = .milliseconds(50)
    timing.returning = .milliseconds(300)
    timing.reconnecting = .seconds(1)
    let channel = setup.channel(timing: timing, connect: connect)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    // The ping that the connection begins with, which a silent host would not read.
    try await waitFor { await setup.host.pings == 1 }
    await channel.setForeground(false)
    await setup.host.silence()
    try await Task.sleep(for: .milliseconds(80))
    return (channel, recorder)
  }

  @Test func resumesAtOnceAndOutOfSightWhenBackAfterTheHostStoppedWaiting() async throws {
    let setup = await Setup()
    let (channel, recorder) = try await awayPastTheHostsSilence(setup)
    await channel.setForeground(true)
    try await waitFor { await setup.host.connections == 2 }
    #expect(try await channel.request("echo", "back") == "back")
    #expect(await setup.host.hellos.last?["resume"] == ["token": "token-1", "received": 0])
    // No ping went on the dead connection first, only the one that each connection begins with, and
    // the screens saw no drop.
    #expect(await setup.host.pings == 2)
    try await Task.sleep(for: .milliseconds(400))
    #expect(recorder.states == [.connecting, .connected])
    #expect(recorder.resumes == 0)
    await channel.stop()
  }

  @Test func showsAQuietDropThatTakesLongerAsReconnecting() async throws {
    let setup = await Setup()
    let host = setup.host
    let slow = Mutex(false)
    let (channel, recorder) = try await awayPastTheHostsSilence(setup) { _ in
      if slow.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(600)) }
      return await host.connect()
    }
    slow.withLock { $0 = true }
    await channel.setForeground(true)
    try await recorder.until { $0.states.last == .reconnecting }
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    // The screens saw the drop, so they hear the session went on.
    #expect(recorder.resumes == 1)
    await channel.stop()
  }

  @Test func showsAQuietDropAsOneWhenTheHostNoLongerKeptTheSession() async throws {
    let setup = await Setup()
    let (channel, recorder) = try await awayPastTheHostsSilence(setup)
    await setup.host.forgetSessions()
    await channel.setForeground(true)
    try await recorder.until { $0.states.count == 4 }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    #expect(recorder.resumes == 0)
    await channel.stop()
  }

  @Test func stopsWhenItsConsumerGoesAway() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    var recorder: Recorder? = Recorder(channel.messages())
    try await recorder!.until { $0.states.last == .connected }
    recorder = nil
    await #expect(throws: HostRequestError(code: "offline", message: "The host is offline.", unsentLocally: true)) {
      try await Task.sleep(for: .milliseconds(50))
      return try await channel.request("echo", .null)
    }
  }

  @Test func skipsPrivateLANAddressesWhenCellularOnly() async throws {
    let lan = DirectAddress(host: "192.168.1.20", port: 47123)
    let ula = DirectAddress(host: "fd00::10", port: 47123)
    let pub = DirectAddress(host: "203.0.113.7", port: 47123)
    let setup = await Setup(addresses: [lan, ula, pub])
    let dialed = Mutex<[DirectAddress]>([])
    let host = setup.host
    let device = setup.device
    let channel = RemoteChannel(
      host: setup.known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      store: setup.store, timing: fastTiming, cellularOnly: true,
      connect: { address in
        dialed.withLock { $0.append(address) }
        guard address == pub else { throw TransportError.closed }
        return await host.connect()
      })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.reaches.last == .direct(pub))
    // 仅蜂窝模式下完全跳过了私网 IPv4 和 ULA IPv6，只尝试了公网直连地址
    #expect(dialed.withLock { $0 } == [pub])
    await channel.stop()
  }

  @Test func aNetworkChangeWhileTheRouteIsReadDialsAgainAtOnceOnTheNewNetwork() async throws {
    let lan = DirectAddress(host: "192.168.1.20", port: 47123)
    let pub = DirectAddress(host: "203.0.113.7", port: 47123)
    let setup = await Setup(addresses: [lan, pub])
    var known = setup.known
    known.relay = HostRelay(id: Relay.hostId(publicKey: Data(repeating: 7, count: 32)), urls: [Relay.main])
    let regions = RelayRegionService(
      main: Relay.main, file: nil, accessToken: { _ in nil }, exchange: { throw TransportError.closed })
    let dialed = Mutex<[DirectAddress]>([])
    let roundStarted = Mutex(false)
    // Only a round that starts at once connects in time.
    var timing = fastTiming
    timing.backoff = .seconds(60)
    timing.maxBackoff = .seconds(60)
    let (host, device) = (setup.host, setup.device)
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device }, store: setup.store,
      relay: RemoteChannel.RelayAccess(token: { _ in nil }, regions: regions, allowed: { false }),
      account: {
        roundStarted.withLock { $0 = true }
        return nil
      },
      timing: timing,
      connect: { address in
        dialed.withLock { $0.append(address) }
        guard address == pub else { throw TransportError.closed }
        return await host.connect()
      })

    // The regions answer nothing until the network has changed.
    let changed = DispatchSemaphore(value: 0)
    defer { changed.signal() }
    let (busy, isBusy) = AsyncStream<Void>.makeStream()
    let holding = Task { await regions.hold(until: changed) { isBusy.yield() } }
    for await _ in busy { break }

    let recorder = Recorder(channel.messages())
    // The round and hello share one account snapshot. The channel next yields at the blocked route lookup.
    try await waitFor { roundStarted.withLock { $0 } }
    await channel.networkChanged(cellularOnly: true)
    #expect(dialed.withLock { $0 }.isEmpty)
    changed.signal()
    await holding.value

    try await recorder.until { $0.states.last == .connected }
    #expect(dialed.withLock { $0 } == [pub])
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
  }

  @Test func networkChangedComparesImmediatelyEvenDuringSlowPingCooldown() async throws {
    let primary = DirectAddress(host: "127.0.0.1", port: 47123)
    let alt = DirectAddress(host: "203.0.113.9", port: 47123)
    let setup = await Setup(addresses: [primary, alt])
    await setup.host.advertise([primary, alt])
    await setup.host.speak(3)
    var timing = fastTiming
    timing.quiet = .milliseconds(40)
    // Keep answer short relative to `patience` so a ping fired during comparePaths()
    // still allows the next delayed ping within the timeout on slower CI runners.
    timing.answer = .milliseconds(500)
    timing.slowCompareGap = .seconds(120)
    let altProbes = Mutex(0)
    let host = setup.host
    let channel = setup.channel(timing: timing) { address in
      if address == alt {
        altProbes.withLock { $0 += 1 }
        throw TransportError.closed
      }
      return await host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    // 1. 注入远超中位数 2 倍的慢 ping，触发一次路径比较，随后进入 2 分钟慢 ping 冷却期
    let beforeCompare = altProbes.withLock { $0 }
    await setup.host.delayPong(.milliseconds(200))
    try await waitFor { altProbes.withLock { $0 } > beforeCompare }
    let afterFirst = altProbes.withLock { $0 }

    // 2. 冷却期内接着出现的慢 ping 不应立即再次探测候选路径
    let pingsBefore = await setup.host.pings
    try await waitFor { await setup.host.pings >= pingsBefore + 2 }
    try await Task.sleep(for: .milliseconds(260))
    #expect(altProbes.withLock { $0 } == afterFirst)

    // 3. 切网主动事件不受 2 分钟冷却限制，立即触发候选路径比较
    await setup.host.delayPong(.zero)
    await channel.networkChanged(cellularOnly: false)
    try await waitFor { altProbes.withLock { $0 } > afterFirst }
    await channel.stop()
  }

  @Test func slowPingDefersComparisonUntilCooldownExpires() async throws {
    let primary = DirectAddress(host: "127.0.0.1", port: 47123)
    let alt = DirectAddress(host: "203.0.113.10", port: 47123)
    let setup = await Setup(addresses: [primary, alt])
    await setup.host.advertise([primary, alt])
    await setup.host.speak(3)
    // Freeze the path clock between pings. A late dial cannot spend any of the cooldown
    // between the start of the comparison and the probe we observe.
    let clock = Mutex(ContinuousClock.now)
    var timing = fastTiming
    timing.now = { clock.withLock { $0 } }
    timing.quiet = .seconds(60)
    timing.slowCompareGap = .milliseconds(800)
    timing.worseCompareGap = timing.slowCompareGap
    let altProbes = Mutex<[ContinuousClock.Instant]>([])
    let host = setup.host
    let channel = setup.channel(timing: timing) { address in
      if address == alt {
        altProbes.withLock { $0.append(.now) }
        throw TransportError.closed
      }
      return await host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    // A manual comparison leaves the first slow ping free to compare immediately.
    await channel.comparePaths()
    let before = altProbes.withLock { $0.count }
    await host.onSessionPing { clock.withLock { $0 = $0 + .milliseconds(10) } }
    await channel.checkConnection()
    try await waitFor { altProbes.withLock { $0.count } > before }
    try await waitFor { await channel.comparisonWaiters == nil }

    // Start a new ping after that comparison. Keep it slow against the new median.
    clock.withLock { $0 = $0 + .milliseconds(1) }
    await host.onSessionPing { clock.withLock { $0 = $0 + .milliseconds(25) } }
    await channel.checkConnection()
    try await waitFor { altProbes.withLock { $0.count } > before + 1 }
    let probes = altProbes.withLock { $0 }
    let second = try #require(probes.dropFirst(before + 1).first)
    // The ping and its check use at most 51 ms of the gap. The timer waits out the rest.
    #expect(second - probes[before] > .milliseconds(700))
    await channel.stop()
  }

  @Test func receivesStreamedJsonResponsesWithAndWithoutDeflate() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    // 1. 超过 64 KiB 的 raw deflate 流式 JSON 响应
    let bigText = String(repeating: "streamed-response-chunk-0123456789\n", count: 2500)
    let expectedBig: JSONValue = ["ok": true, "content": .string(bigText), "count": 2500]
    let gotBig = try await channel.request("streamed.deflate", expectedBig)
    #expect(gotBig == expectedBig)

    // 2. 未压缩 UTF-8 流式 JSON 响应
    let expectedPlain: JSONValue = ["ok": true, "note": "plain-utf8-流式内容"]
    let gotPlain = try await channel.request("streamed.plain", expectedPlain)
    #expect(gotPlain == expectedPlain)

    // 3. 流被主机中途取消时立即透传错误，不挂起调用方
    await #expect(throws: HostRequestError(code: "internal", message: "Stream aborted")) {
      _ = try await channel.request("streamed.cancel", .null)
    }
    await channel.stop()
  }

  @Test func reconnectTearsDownLiveSessionAndStartsFreshNonResumedConnection() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    // Calling `retry()` while a live session exists must remain a no-op so sign-in retries never
    // disrupt an already-healthy direct or own-relay connection.
    await channel.retry()
    try await Task.sleep(for: .milliseconds(50))
    #expect(await setup.host.connections == 1)
    #expect(recorder.states == [.connecting, .connected])

    // Calling `reconnect()` tears down the active session and dials a fresh non-resumed session.
    await channel.reconnect()
    try await recorder.until { $0.states.count == 4 }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    #expect(recorder.resumes == 0)
    #expect(await setup.host.connections == 2)
    #expect(await setup.host.hellos.count == 2)
    #expect(await setup.host.hellos.last?["resume"] == nil)
    #expect(try await channel.request("echo", "recovered") == "recovered")
    await channel.stop()
  }

  @Test func reconnectRecoversSilencedHalfOpenSessionImmediatelyWithoutWaitingForKeepalive() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    var timing = fastTiming
    timing.quiet = .seconds(60)
    timing.answer = .seconds(60)
    timing.waitingQuiet = .seconds(60)
    timing.waitingAnswer = .seconds(60)
    let channel = setup.channel(timing: timing)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    // Make the live socket silently half-open (accepting writes, never replying).
    await setup.host.silence()
    let stalled = Task { try await channel.request("echo", "stalled") }
    try await Task.sleep(for: .milliseconds(30))

    let started = ContinuousClock.now
    await channel.reconnect()
    await #expect(throws: HostRequestError(code: "host_restarted", message: "The connection to the host dropped.")) {
      try await stalled.value
    }
    try await recorder.until { $0.states.count == 4 }
    #expect(ContinuousClock.now - started < .seconds(2))
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    #expect(recorder.resumes == 0)
    #expect(await setup.host.connections == 2)
    #expect(try await channel.request("echo", "fresh") == "fresh")
    await channel.stop()
  }

  @Test func reconnectWhenHostUnavailableTransitionsToUnreachableThenRetryWakesImmediately() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    let host = setup.host
    let accepting = Mutex(true)
    var timing = fastTiming
    timing.reconnecting = .milliseconds(120)
    timing.backoff = .seconds(30)
    timing.maxBackoff = .seconds(30)
    let channel = setup.channel(timing: timing) { _ in
      guard accepting.withLock({ $0 }) else { throw TransportError.closed }
      return await host.connect()
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    // Half-open session while the host becomes completely unreachable: reconnect must not wedge.
    await setup.host.silence()
    accepting.withLock { $0 = false }
    await channel.reconnect()
    try await recorder.until { $0.states.last == .unreachable }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .unreachable])

    // Once the host is back, normal offline `retry()` (session == nil) wakes immediately out of
    // the 30s backoff and reconnects cleanly.
    accepting.withLock { $0 = true }
    let started = ContinuousClock.now
    await channel.retry()
    try await recorder.until { $0.states.last == .connected }
    #expect(ContinuousClock.now - started < .seconds(2))
    #expect(try await channel.request("echo", "back") == "back")
    await channel.stop()
  }

  @Test func reconnectAbortsQuietDropAndStartsFreshNonResumedSession() async throws {
    let setup = await Setup()
    let host = setup.host
    let slow = Mutex(false)
    let (channel, recorder) = try await awayPastTheHostsSilence(setup) { _ in
      if slow.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(300)) }
      return await host.connect()
    }
    slow.withLock { $0 = true }
    await channel.setForeground(true)
    // Allow the quiet resuming attempt to start, then request a clean reconnect.
    try await Task.sleep(for: .milliseconds(40))
    slow.withLock { $0 = false }
    await channel.reconnect()
    try await recorder.until { $0.states.count == 4 }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    #expect(recorder.resumes == 0)
    #expect(await setup.host.hellos.last?["resume"] == nil)
    #expect(try await channel.request("echo", "after-quiet") == "after-quiet")
    await channel.stop()
  }

  @Test func reconnectDoesNotResurrectEndedChannel() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await setup.host.close(.removed)
    try await recorder.until { $0.states.last == .unreachable }

    await channel.reconnect()
    try await Task.sleep(for: .milliseconds(100))
    #expect(await setup.host.connections == 1)
    #expect(recorder.states == [.connecting, .connected, .unreachable])
    await channel.stop()
  }

  @Test(arguments: [ClosingReason.updateClient, .updateHost, .invalid, .otherAccount])
  func retryDialsAHostThatEndedTheChannelAndStillKnowsThisDevice(reason: ClosingReason) async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await setup.host.close(reason)
    try await recorder.until { $0.states.last == .unreachable }

    // Nothing was settled yet: the host says why again, and the channel waits for the next retry.
    await setup.host.greet(.closing(reason))
    await channel.retry()
    try await recorder.until { $0.closings == [reason, reason] && $0.states.last == .unreachable }
    try await Task.sleep(for: .milliseconds(150))
    #expect(await setup.host.connections == 2)

    await setup.host.greet(.welcome)
    await channel.retry()
    try await recorder.until { $0.states.last == .connected }
    #expect(
      recorder.states == [
        .connecting, .connected, .unreachable, .connecting, .unreachable, .connecting, .connected,
      ])
    #expect(try await channel.request("echo", "back") == "back")
    await channel.stop()
  }

  @Test(arguments: [ClosingReason.removed, .rejected])
  func retryLeavesAHostThatForgotThisDeviceAlone(reason: ClosingReason) async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await setup.host.close(reason)
    try await recorder.until { $0.states.last == .unreachable }

    await channel.retry()
    try await Task.sleep(for: .milliseconds(150))
    #expect(await setup.host.connections == 1)
    #expect(recorder.states == [.connecting, .connected, .unreachable])
    #expect(recorder.closings == [reason])
    await channel.stop()
  }
}

extension RelayRegionService {
  /// Keeps the service busy, so whoever asks it anything waits, until `released` is signalled.
  fileprivate func hold(until released: DispatchSemaphore, holding: @Sendable () -> Void) {
    holding()
    _ = released.wait(timeout: .now() + 10)
  }
}

extension Setup {
  var storeFile: URL { store.file }
}

@Suite struct ComparingWithTrials {
  private enum Change: CaseIterable, Sendable { case drain, network, manual, background }

  private func connected(
    _ setup: Setup, relays: FakeRelays, modern: Bool,
    pause: @escaping PathTrial.Pause
  ) async throws -> (RemoteChannel, Recorder) {
    let relay = HostRelay(
      id: Relay.hostId(publicKey: setup.host.key.publicKey), urls: [mainRelay],
      own: OwnRelayEndpoint(url: ownRelay, pin: ownPin))
    await setup.host.useRelay(relay)
    await setup.host.speak(3)
    await setup.host.offer(features: modern ? [PathTrial.feature] : [])
    var known = setup.known
    known.relay = relay
    known.relayRoutePreference = .auto
    relays.online(relay.id, host: setup.host)
    relays.own(ownRelay)
    relays.set(.silent, for: ownRelay)
    relays.paces.withLock {
      $0[mainRelay] = (.milliseconds(300), [])
      $0[ownRelay] = (.milliseconds(50), [])
    }
    var timing = fastTiming
    timing.now = relays.usePathClock()
    timing.trialPause = pause
    var access = RemoteChannel.RelayAccess(
      main: mainRelay, token: { _ in "token-a" }, allowed: { true }, open: relays.open)
    access.stagger = .zero
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { [device = setup.device] in device }, store: setup.store, relay: access,
      timing: timing, connect: { _ in throw TransportError.closed })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(try await channel.request("echo", 0) == 0)
    relays.set(.up, for: ownRelay)
    return (channel, recorder)
  }

  @Test func oldHostsMoveWithoutPaddedPings() async throws {
    let setup = await Setup(addresses: [])
    let (channel, recorder) = try await connected(setup, relays: FakeRelays(), modern: false) { _ in
      Issue.record("An old host was asked for a trial")
      throw CancellationError()
    }
    await channel.comparePaths()
    try await recorder.until { $0.reaches.last == .relay(origin: ownRelay, region: nil, own: true) }
    #expect(await setup.host.trialPads.isEmpty)
    await channel.stop()
  }

  @Test(arguments: ["standby", "relay", "drain", "cellular", "background", "pending"])
  func comparesCarriersOnTheSessionThatReportsBacklog(_ scenario: String) async throws {
    let direct = scenario != "relay"
    let address = DirectAddress(host: "127.0.0.1", port: 47123)
    let setup = await Setup(addresses: direct ? [address] : [])
    let relays = FakeRelays()
    let slow = direct ? mainRelay : "https://slow.relay.kettu.test"
    let extra = "https://extra.relay.kettu.test"
    let urls = direct ? [mainRelay, regionRelay] : [mainRelay, slow, regionRelay, extra]
    let named = HostRelay(id: Relay.hostId(publicKey: setup.host.key.publicKey), urls: urls)
    relays.online(named.id, host: setup.host)
    await setup.host.speak(3)
    await setup.host.useRelay(named)
    await setup.host.listen(at: direct ? [address] : [])
    await setup.host.offer(features: [standbyFeature, PathTrial.feature])
    var known = setup.known
    if !direct { known.relay = named }
    known.relayRoutePreference = .auto
    var access = RemoteChannel.RelayAccess(main: mainRelay, token: { _ in "token-a" }, open: relays.open)
    access.stagger = .seconds(10)
    let clock = Mutex(ContinuousClock.now)
    var timing = fastTiming
    timing.now = {
      clock.withLock { now in
        now = now + .milliseconds(40)
        return now
      }
    }
    let channel: RemoteChannel
    let connect: RemoteChannel.Connect = { [host = setup.host] _ in await host.connect() }
    let client = ClientInfo(version: "1.2.3", platform: "ios")
    if scenario == "pending" {
      let secret = Data(repeating: 8, count: 32)
      let key = NoiseKeyPair()
      let code = PairingCode(hostKey: setup.host.key.publicKey, secret: secret, addresses: [address])
      await setup.host.open(code: secret)
      channel = RemoteChannel(
        pairing: code, device: PairingDevice(name: "Phone", model: "Phone"), client: client, deviceKey: { key },
        link: PairingStart(), relay: access, timing: timing, connect: connect)
      _ = try await channel.pair()
      #expect(channel.pendingHost?.isPending == true)
    } else {
      channel = RemoteChannel(
        host: known, client: client, deviceKey: { [device = setup.device] in device }, store: setup.store,
        relay: access, timing: timing, connect: connect)
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    if direct { try await waitFor { await channel.hasStandby } }
    #expect(relays.connects.map(\.origin) == [mainRelay])
    if scenario == "cellular" { await channel.setCellularOnly(true) }
    if scenario == "background" { await channel.setForeground(false) }

    // The first handshake check starts the rate interval. Feed the session 18 KiB/s
    // through real stream frames, then report a backlog in the next ordinary pong.
    _ = try await channel.request("pattern.read", ["sizes": [147456]])
    clock.withLock { $0 = $0 + .seconds(8) }
    await setup.host.reportBacklog(20_000, fullReplies: regionRelay, pausing: scenario == "drain" ? slow : nil)
    await channel.checkConnection()
    _ = try await channel.request("echo", 1)
    if ["cellular", "background", "pending"].contains(scenario) {
      await channel.comparePaths()
      #expect(await setup.host.trialPads.isEmpty)
      #expect(relays.connects.map(\.origin) == [mainRelay])
      await channel.stop()
      return
    }

    try await waitFor { await setup.host.trialPads.count == 10 }
    let sent = await setup.host.trialsByOrigin
    #expect(sent[regionRelay] == PathTrial.trialPads)
    #expect(sent[slow] == PathTrial.trialPads)
    #expect(!relays.connects.contains { $0.origin == extra })
    let initial = try #require(recorder.reaches.first)
    #expect(await channel.times.pace(initial.pathKey) != nil)
    #expect(relays.connects.filter { $0.origin == mainRelay }.count == 1)
    #expect(await setup.host.triedOnSession == false)
    if scenario == "drain" {
      // The faster candidate has answered. Keep the standby's replies back until it drains.
      let hk = try #require(relays.sockets.first { $0.url.host() == "hk.relay.kettu.test" })
      hk.drain()
      try await waitFor { hk.isClosed }
      try await setup.host.releaseTrialReplies()
      try await waitFor { await channel.comparisonWaiters == nil }
      #expect(recorder.reaches == [.direct(address)])
      #expect(await setup.host.hellos.count == 2)
    } else {
      try await recorder.until { $0.reaches.last == .relay(origin: regionRelay, region: "hk", own: false) }
      #expect(recorder.reaches.count == 2)
    }
    #expect(try await channel.request("echo", 2) == 2)
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
  }

  @Test func failedSecondSocketDoesNotPenalizeTheLiveRelay() async throws {
    let setup = await Setup(addresses: [])
    let relays = FakeRelays()
    let (channel, recorder) = try await connected(setup, relays: relays, modern: true) { _ in
      throw CancellationError()
    }
    let before = relays.sockets.count
    relays.set(.down, for: mainRelay)
    relays.paces.withLock {
      $0[mainRelay] = (.milliseconds(300), [.milliseconds(440)])
      $0[ownRelay] = (.milliseconds(305), [])
    }
    // A single delayed pong asks for a second connection beside this one.
    await channel.checkConnection()
    try await waitFor {
      let more = relays.sockets.dropFirst(before)
      return more.contains { $0.url.host() == "relay.kettu.test" && $0.isClosed }
        && more.contains { $0.url.host() == "203.0.113.7" && $0.isClosed }
    }
    #expect(try await channel.request("echo", 3) == 3)
    #expect(await channel.times.recentFailureCount("relay \(mainRelay)") == 0)
    #expect(recorder.reaches == [.relay(origin: mainRelay, region: nil, own: false)])
    await channel.stop()
  }

  @Test func retriesAnUnansweredHeartbeatAfterALockedComparison() async throws {
    let setup = await Setup(addresses: [])
    let relays = FakeRelays()
    let named = HostRelay(
      id: Relay.hostId(publicKey: setup.host.key.publicKey), urls: [mainRelay],
      own: OwnRelayEndpoint(url: ownRelay, pin: ownPin))
    relays.online(named.id, host: setup.host)
    relays.own(ownRelay)
    await setup.host.useRelay(named)
    await setup.host.speak(3)
    await setup.host.listen(at: [DirectAddress(host: "127.0.0.1", port: 47123)])
    var known = setup.known
    known.relay = named
    known.relayRoutePreference = .own
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    var timing = fastTiming
    timing.relayWaitingQuiet = .milliseconds(60)
    timing.relayWaitingEarlyCompare = .milliseconds(50)
    timing.relayWaitingAnswer = .seconds(5)
    let access = RemoteChannel.RelayAccess(main: mainRelay, token: { _ in "token-a" }, open: relays.open)
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { [device = setup.device] in device },
      store: setup.store, relay: access, timing: timing,
      connect: { _ in
        await gate.pass()
        throw TransportError.closed
      })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.reaches == [.relay(origin: ownRelay, region: nil, own: true)])
    #expect(try await channel.request("echo", 0) == 0)
    // The manual pick locks the first round to the direct address. Only an
    // emergency round may also try main, which can resume the unread request.
    let first = Task { await channel.comparePaths() }
    try await waitFor { gate.held == 1 }
    await setup.host.silence()
    let answer = Task { try await channel.request("echo", "rescued") }
    try await waitFor { await channel.comparisonWaiters == 1 }
    gate.open()
    await first.value
    try await recorder.until(within: .seconds(3)) {
      $0.reaches.last == .relay(origin: mainRelay, region: nil, own: false)
    }
    #expect(try await answer.value == "rescued")
    #expect(recorder.states == [.connecting, .connected])
    #expect(relays.connects.filter { $0.origin == ownRelay }.allSatisfy { $0.token == nil })
    await channel.stop()
  }

  @Test func interruptsTrialsBeforeTheNextTick() async throws {
    for change in Change.allCases {
      let setup = await Setup(addresses: [])
      let relays = FakeRelays()
      let (channel, recorder) = try await connected(setup, relays: relays, modern: true) { _ in
        // No tick or timeout until cancellation.
        let (events, writer) = AsyncStream<Void>.makeStream()
        defer { writer.finish() }
        for await _ in events {}
        try Task.checkCancellation()
      }
      let comparing = Task { await channel.comparePaths() }
      try await waitFor { await setup.host.trialPads.isEmpty == false }
      #expect(await setup.host.triedOnSession == false)
      switch change {
      case .drain:
        relays.sockets.first(where: { $0.url.host() == URL(string: mainRelay)?.host() && !$0.isClosed })?.drain()
      case .network: await channel.networkChanged()
      case .manual: await channel.setRelayRoutePreference(.own)
      case .background: await channel.setForeground(false)
      }
      await comparing.value
      if change == .background {
        #expect(recorder.reaches.last == .relay(origin: mainRelay, region: nil, own: false))
      } else {
        try await recorder.until { $0.reaches.last == .relay(origin: ownRelay, region: nil, own: true) }
        #expect(try await channel.request("echo", 1) == 1)
      }
      if change == .manual { await channel.comparePaths() }
      #expect(await setup.host.trialPads == [1])
      #expect(relays.connects.filter { $0.origin == ownRelay }.allSatisfy { $0.token == nil })
      await channel.stop()
    }
  }
}
