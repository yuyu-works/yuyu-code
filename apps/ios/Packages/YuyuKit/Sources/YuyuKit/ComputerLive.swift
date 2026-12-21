import Foundation

private let maxCounter = 9_007_199_254_740_991
private let headerLimit = 32 * 1024

private func counter(_ value: JSONValue?) -> Int? {
  guard case .int(let number) = value, (1...maxCounter).contains(number) else { return nil }
  return number
}

private func identifier(_ value: JSONValue?) -> String? {
  guard let raw = value?.stringValue, raw.utf8.count == 36, UUID(uuidString: raw) != nil else { return nil }
  // The host compares its identifiers byte-for-byte.
  return raw
}

func computerLiveReasonCode(_ value: JSONValue?) -> String? {
  guard let code = value?.stringValue else { return nil }
  switch code {
  case "host_timeout", "no_window", "idle", "frame_timeout", "relay_restricted", "policy",
    "no_rd_node", "signed-out", "account_mismatch", "busy", "account-limit", "update_host",
    "update_viewer", "host_offline", "disabled", "remote_disabled", "approval_pending", "forbidden",
    "screen_recording", "accessibility", "permission_unknown", "minimized", "not_visible", "window_gone",
    "locked", "screen_only", "remote_target", "capture_unsupported", "capture_failed", "frame_too_large",
    "control_busy", "not_controller", "stale_frame", "focus_lost", "input_unsupported":
    return code
  default: return "unknown"
  }
}

public struct ComputerLiveStatus: Equatable, Sendable {
  public enum State: String, Sendable {
    case waiting, ready, streaming, unavailable, ended
  }

  public let requestId: String
  public let viewerId: String?
  public let state: State
  public let reason: String?
  public let retryable: Bool
  public let actions: Set<String>
  public let rev: Int

  public init?(_ message: JSONObject) {
    guard message["type"] == "computer.live.status",
      let requestId = message["requestId"]?.stringValue, (1...128).contains(requestId.utf8.count),
      requestId.utf8.allSatisfy({
        (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
      }),
      let raw = message["state"]?.stringValue, let state = State(rawValue: raw),
      let retryable = message["retryable"]?.boolValue, let rev = counter(message["rev"])
    else { return nil }
    let viewerId = identifier(message["viewerId"])
    guard viewerId != nil || (message["viewerId"] == nil && (state == .unavailable || state == .ended)),
      message["reason"] == nil || message["reason"]?.stringValue != nil
    else { return nil }
    var actions = Set<String>()
    if let value = message["actions"] {
      guard case .array(let items) = value else { return nil }
      for item in items {
        guard let action = item.stringValue, action == "click" || action == "type" else { return nil }
        actions.insert(action)
      }
    }
    self.requestId = requestId
    self.viewerId = viewerId
    self.state = state
    self.reason = computerLiveReasonCode(message["reason"])
    self.retryable = retryable
    self.actions = actions
    self.rev = rev
  }

  fileprivate var terminal: Bool { state == .unavailable || state == .ended }
}

public struct ComputerLiveFrame: Equatable, Sendable {
  public let rev: Int
  public let epoch: String
  public let seq: Int
  public let width: Int
  public let height: Int
  public let jpeg: Data
}

public struct ComputerLiveResult: Equatable, Sendable {
  public let id: Int
  public let ok: Bool
  public let reason: String?
  public let controlId: String?
  public let rev: Int?
}

public enum ComputerLivePacket: Equatable, Sendable {
  case frame(ComputerLiveFrame)
  case result(ComputerLiveResult)
}

public enum ComputerLiveError: Error, Sendable, Equatable {
  case invalidRecord
}

private struct FrameHeader: Sendable {
  let rev: Int
  let epoch: String
  let seq: Int
  let width: Int
  let height: Int
  let bytes: Int

  init(_ json: JSONObject) throws {
    guard json.count == 8, json["mime"] == "image/jpeg",
      let rev = counter(json["rev"]), let epoch = identifier(json["epoch"]),
      let seq = counter(json["seq"]), let width = counter(json["width"]), width <= 1280,
      let height = counter(json["height"]), height <= 1280,
      let bytes = counter(json["bytes"]), bytes <= 192 * 1024
    else { throw ComputerLiveError.invalidRecord }
    self.rev = rev
    self.epoch = epoch
    self.seq = seq
    self.width = width
    self.height = height
    self.bytes = bytes
  }

  // Check SOF dimensions before handing untrusted bytes to a platform decoder.
  func frame(_ jpeg: Data) throws -> ComputerLiveFrame {
    guard bytes == jpeg.count, jpeg.starts(with: [0xff, 0xd8]), jpeg.suffix(2).elementsEqual([0xff, 0xd9])
    else { throw ComputerLiveError.invalidRecord }
    func word(_ i: Int) -> Int { Int(jpeg[i]) << 8 | Int(jpeg[i + 1]) }
    var at = 2
    while at + 9 < bytes, jpeg[at] == 0xff {
      let marker = jpeg[at + 1]
      let size = word(at + 2)
      guard size >= 2, at + 2 + size <= bytes - 2 else { break }
      if marker == 0xc0 || marker == 0xc2 {
        guard size >= 8, word(at + 5) == height, word(at + 7) == width else { break }
        return ComputerLiveFrame(rev: rev, epoch: epoch, seq: seq, width: width, height: height, jpeg: jpeg)
      }
      if marker == 0xda { break }
      at += 2 + size
    }
    throw ComputerLiveError.invalidRecord
  }
}

private extension ComputerLiveResult {
  static func parse(_ json: JSONObject) throws -> Self {
    guard json.keys.allSatisfy({ ["type", "id", "ok", "reason", "controlId", "rev"].contains($0) }),
      let id = counter(json["id"]), let ok = json["ok"]?.boolValue
    else { throw ComputerLiveError.invalidRecord }
    let reason = computerLiveReasonCode(json["reason"])
    let rev = counter(json["rev"])
    let controlId = identifier(json["controlId"])
    guard json["rev"] == nil || rev != nil, json["reason"] == nil || (!ok && reason != nil),
      json["controlId"] == nil || (ok && controlId != nil && rev != nil)
    else { throw ComputerLiveError.invalidRecord }
    return Self(id: id, ok: ok, reason: reason, controlId: controlId, rev: rev)
  }
}

/// Decodes a single data stream. A malformed record permanently closes the decoder.
public struct ComputerLiveDecoder: Sendable {
  private var buffer = Data()
  private var length: Int?
  private var header: FrameHeader?
  private var failed = false

  public init() {}

  public mutating func push(_ chunk: Data) throws -> [ComputerLivePacket] {
    guard !failed else { throw ComputerLiveError.invalidRecord }
    var packets: [ComputerLivePacket] = []
    var offset = chunk.startIndex
    do {
      while offset < chunk.endIndex {
        let size = header?.bytes ?? length ?? 4
        let n = min(size - buffer.count, chunk.endIndex - offset)
        buffer.append(contentsOf: chunk[offset..<(offset + n)])
        offset += n
        guard buffer.count == size else { break }
        let bytes = buffer
        buffer = Data()
        if let header {
          packets.append(.frame(try header.frame(bytes)))
          self.header = nil
        } else if length != nil {
          length = nil
          guard !bytes.contains(0), String(data: bytes, encoding: .utf8) != nil else {
            throw ComputerLiveError.invalidRecord
          }
          let json = try JSONDecoder().decode(JSONObject.self, from: bytes)
          switch json["type"]?.stringValue {
          case "frame": header = try FrameHeader(json)
          case "result": packets.append(.result(try .parse(json)))
          default: throw ComputerLiveError.invalidRecord
          }
        } else {
          let count = bytes.reduce(0) { ($0 << 8) | Int($1) }
          guard (1...headerLimit).contains(count) else { throw ComputerLiveError.invalidRecord }
          length = count
        }
      }
    } catch {
      // Do not expose image fragments or input in decoding errors.
      failed = true
      buffer = Data()
      header = nil
      throw ComputerLiveError.invalidRecord
    }
    return packets
  }
}

private func encodeCommand(_ command: JSONObject) -> Data? {
  guard let json = try? JSONEncoder().encode(command), json.count <= headerLimit else { return nil }
  return withUnsafeBytes(of: UInt32(json.count).bigEndian) { Data($0) } + json
}

/// One control subscription and its dedicated data stream. Discard the whole
/// viewer on disconnection or write failure. Commands must never be replayed.
public struct ComputerLiveViewer: Sendable {
  private struct Intent: Sendable {
    let id: Int
    let takeOver: Bool
    let rev: Int
    let epoch: String
    let seq: Int
  }
  private struct Grant: Sendable {
    let id: String
    let rev: Int
    let epoch: String
  }

  public let requestId: String
  public private(set) var status: ComputerLiveStatus?
  public private(set) var frame: ComputerLiveFrame?
  private var ahead: ComputerLiveFrame?
  private var intent: Intent?
  private var grant: Grant?
  private var lastId = 0
  private var lastSeq = 0
  private var acknowledged = 0
  private var staleThrough = 0
  private var refusal: String?

  public init(requestId: String) { self.requestId = requestId }

  public var reason: String? { refusal ?? status?.reason }
  public var pending: Bool { intent != nil }
  public var pendingId: Int? { intent?.id }
  public var hasControl: Bool { grant != nil }
  public var controlling: Bool {
    guard let grant, let frame else { return false }
    return grant.rev == frame.rev && grant.epoch == frame.epoch && acknowledged == frame.seq
  }

  private var ready: Bool {
    guard let status, status.state == .streaming, status.reason == nil,
      !status.actions.isEmpty, let frame, frame.rev == status.rev
    else { return false }
    return !pending && frame.seq == acknowledged && frame.seq > staleThrough
  }

  public var canTakeOver: Bool { ready && grant == nil }
  public var canClick: Bool { ready && controlling && status?.actions.contains("click") == true }
  public var canType: Bool { ready && controlling && status?.actions.contains("type") == true }

  @discardableResult
  public mutating func receive(_ next: ComputerLiveStatus) -> Bool {
    guard next.requestId == requestId else { return false }
    if let status {
      guard !status.terminal, next.viewerId == status.viewerId, next.rev >= status.rev else { return false }
      // Renewals may repeat the current status, but cannot amend it in place.
      if next.rev == status.rev { return next == status }
    }
    status = next
    frame = nil
    refusal = nil
    if next.state != .streaming || next.actions.isEmpty || next.reason != nil {
      intent = nil
      grant = nil
    } else {
      if let grant, grant.rev < next.rev { self.grant = nil }
      // The control connection can report successful takeover before the stream's result.
      if let intent, !intent.takeOver || next.rev != intent.rev + 1 { self.intent = nil }
    }
    if next.terminal { ahead = nil }
    if let ahead, ahead.rev <= next.rev {
      self.ahead = nil
      if ahead.rev == next.rev && next.state == .streaming { present(ahead) }
    }
    return true
  }

  @discardableResult
  public mutating func receive(_ packet: ComputerLivePacket) -> Bool {
    guard status?.terminal != true else { return false }
    switch packet {
    case .result(let result):
      return complete(result)
    case .frame(let next):
      let revision = status?.rev ?? 0
      guard next.seq > lastSeq, next.rev >= revision, next.rev >= (ahead?.rev ?? 0),
        next.rev >= (grant?.rev ?? 0)
      else { return false }
      // One frame per revision may be waiting for display, even if its status is still in flight.
      // A new revision retires that slot without waiting for an obsolete acknowledgment.
      if ahead?.rev == next.rev { return false }
      if next.rev == revision {
        guard status?.state == .streaming else { return false }
        if let frame, frame.epoch != next.epoch || frame.seq != acknowledged { return false }
        present(next)
      } else {
        // A different connection carries status. Keep only the latest revision.
        frame = nil
        ahead = next
        if let grant, grant.rev < next.rev { self.grant = nil }
      }
      lastSeq = next.seq
      return true
    }
  }

  private mutating func present(_ next: ComputerLiveFrame) {
    if grant?.epoch != next.epoch { grant = nil }
    if intent?.epoch != next.epoch { intent = nil }
    frame = next
  }

  private mutating func complete(_ result: ComputerLiveResult) -> Bool {
    guard let intent, intent.id == result.id else { return false }
    self.intent = nil
    if !result.ok {
      refusal = result.reason ?? "unknown"
      switch refusal {
      case "stale_frame": staleThrough = max(staleThrough, intent.seq)
      case "focus_lost", "input_unsupported": break
      default: grant = nil
      }
      return true
    }
    staleThrough = max(staleThrough, intent.seq)
    if intent.takeOver {
      guard let id = result.controlId, let rev = result.rev, rev == intent.rev + 1,
        rev >= (status?.rev ?? 0), rev >= (ahead?.rev ?? 0),
        frame == nil || frame?.epoch == intent.epoch,
        ahead == nil || ahead?.epoch == intent.epoch
      else {
        refusal = "stale_frame"
        return true
      }
      grant = Grant(id: id, rev: rev, epoch: intent.epoch)
      if frame?.rev != rev { frame = nil }
    }
    return true
  }

  /// Call only after the platform decoder succeeded and this frame was displayed.
  public mutating func ack(_ shown: ComputerLiveFrame) -> Data? {
    guard shown == frame, shown.seq > acknowledged,
      let data = encodeCommand(["type": "ack", "epoch": .string(shown.epoch), "seq": .int(shown.seq)])
    else { return nil }
    acknowledged = shown.seq
    if refusal == "stale_frame", shown.seq > staleThrough { refusal = nil }
    return data
  }

  public mutating func refresh() -> Data? {
    guard status?.state == .streaming, !pending else { return nil }
    staleThrough = lastSeq
    return encodeCommand(["type": "refresh"])
  }

  public mutating func takeOver() -> Data? {
    guard canTakeOver else { return nil }
    return send(["type": "takeOver"], takeOver: true)
  }

  public mutating func click(u: Double, v: Double) -> Data? {
    guard canClick, u >= 0, u < 1, v >= 0, v < 1 else { return nil }
    return send(["type": "click", "u": .double(u), "v": .double(v)])
  }

  public mutating func type(_ text: String) -> Data? {
    guard canType, !text.isEmpty, text.utf8.count <= 4096 else { return nil }
    return send(["type": "type", "text": .string(text)])
  }

  private mutating func send(_ fields: JSONObject, takeOver: Bool = false) -> Data? {
    guard let frame, lastId < maxCounter else { return nil }
    var command = fields
    command["epoch"] = .string(frame.epoch)
    command["seq"] = .int(frame.seq)
    command["id"] = .int(lastId + 1)
    if !takeOver {
      guard let grant else { return nil }
      command["controlId"] = .string(grant.id)
    }
    guard let data = encodeCommand(command) else { return nil }
    lastId += 1
    intent = Intent(id: lastId, takeOver: takeOver, rev: frame.rev, epoch: frame.epoch, seq: frame.seq)
    refusal = nil
    return data
  }

  public mutating func revoke() {
    intent = nil
    grant = nil
    frame = nil
    ahead = nil
    staleThrough = lastSeq
    refusal = nil
  }
}
