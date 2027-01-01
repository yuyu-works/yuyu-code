import Foundation
import Security
import Synchronization

// Binary Data Lane protocol codecs (`rd/control` length-prefixed UTF-8 JSON and `rd/video`
// 24-byte Big-Endian packet framing), immediate receive-ack scheduling, and
// `RemoteDesktopBinarySession` managing `rd/control` + `rd/video` streams over `ClientDataLane`.

/// Wire constants for the binary Remote Desktop Data Lane protocol (`sh.kettu.remote-desktop`).
public enum RemoteDesktopBinaryConstants {
  public static let pluginId = "sh.kettu.remote-desktop"
  public static let controlChannel = "rd/control"
  public static let videoChannel = "rd/video"
  static let mediaChannel = "rd/media"
  static let mediaFeature = "remote-desktop-media"
  public static let audioChannel = "rd/audio"
  static let clipChannel = "rd/clip"

  public static let controlInitWindow = 262_144
  public static let videoInitWindow = 1_048_576

  public static let controlHeaderBytes = 4
  public static let maxControlMessageBytes = 65_536

  public static let videoHeaderBytes = 24
  public static let videoProtocolVersion: UInt8 = 1
  public static let maxVideoPayloadBytes = 4_194_304
  public static let maxDisplayIndex: UInt8 = 15

  public static let flagCursorIncluded: UInt8 = 0x01
  public static let flagHardwareEncoded: UInt8 = 0x02

  public static let frameKindH264Config: UInt8 = 0x01
  public static let frameKindH264Key: UInt8 = 0x02
  public static let frameKindH264Delta: UInt8 = 0x03
  public static let frameKindJpeg: UInt8 = 0x10

  /// Minimum interval between `video.requestKeyframe` recovery requests (300 ms).
  public static let keyframeRecoveryMinGap: Duration = .milliseconds(300)
  /// Maximum queued frames in the decoder before deferring immediate receive-acks.
  public static let maxDecoderQueueBeforeAckDefer = 2
}

// MARK: - Binary `rd/video` Packet Framing (24-byte Big-Endian Header)

/// Decoded `rd/video` packet with its 24-byte Big-Endian header fields and raw payload (zero base64).
public struct RemoteDesktopVideoPacket: Hashable, Sendable {
  public var kind: RemoteDesktopFrame.Kind
  public var displayIndex: Int
  public var cursorIncluded: Bool
  public var hardwareEncoded: Bool
  public var seq: UInt32
  public var timestampUs: UInt64
  public var width: Int
  public var height: Int
  public var payload: Data

  public init(
    kind: RemoteDesktopFrame.Kind,
    displayIndex: Int,
    cursorIncluded: Bool,
    hardwareEncoded: Bool,
    seq: UInt32,
    timestampUs: UInt64,
    width: Int,
    height: Int,
    payload: Data
  ) {
    self.kind = kind
    self.displayIndex = displayIndex
    self.cursorIncluded = cursorIncluded
    self.hardwareEncoded = hardwareEncoded
    self.seq = seq
    self.timestampUs = timestampUs
    self.width = width
    self.height = height
    self.payload = payload
  }

  /// Total wire byte size (24-byte header + raw payload length), reported in `video.ack.bytes`.
  public var wireByteCount: Int {
    RemoteDesktopBinaryConstants.videoHeaderBytes + payload.count
  }

  /// Converts this binary packet into a `RemoteDesktopFrame` for the shared decoder pipeline.
  public func asFrame(viewerId: String) -> RemoteDesktopFrame {
    RemoteDesktopFrame(
      viewerId: viewerId,
      kind: kind,
      displayIndex: displayIndex,
      seq: Int(seq),
      timestampUs: Int64(bitPattern: timestampUs),
      width: width,
      height: height,
      cursorIncluded: cursorIncluded,
      hardwareEncoded: hardwareEncoded,
      data: payload
    )
  }
}

/// Errors encountered when encoding or decoding binary `rd/video` or `rd/control` frames.
public enum RemoteDesktopBinaryError: Error, Equatable, Sendable, LocalizedError {
  case invalidVersion(UInt8)
  case invalidFrameKind(UInt8)
  case invalidDisplayIndex(Int)
  case invalidDimensions(width: Int, height: Int)
  case payloadTooLarge(Int)
  case invalidControlLength(Int)
  case invalidControlJSON
  case truncatedFrame

  public var errorDescription: String? {
    switch self {
    case .invalidVersion(let v): "Unsupported rd/video header version \(v)"
    case .invalidFrameKind(let k): "Unknown rd/video frameKind 0x\(String(k, radix: 16))"
    case .invalidDisplayIndex(let i): "Invalid rd/video displayIndex \(i)"
    case .invalidDimensions(let w, let h): "Invalid rd/video dimensions \(w)x\(h)"
    case .payloadTooLarge(let n): "rd/video payload length \(n) exceeds limit"
    case .invalidControlLength(let n): "Invalid rd/control frame length \(n)"
    case .invalidControlJSON: "Invalid UTF-8 JSON object on rd/control"
    case .truncatedFrame: "Truncated binary frame"
    }
  }
}

/// Stateless 24-byte Big-Endian `rd/video` and 4-byte Big-Endian `rd/control` wire codecs.
public enum RemoteDesktopBinaryCodec {
  public static func frameKindByte(for kind: RemoteDesktopFrame.Kind) -> UInt8 {
    switch kind {
    case .config: RemoteDesktopBinaryConstants.frameKindH264Config
    case .key: RemoteDesktopBinaryConstants.frameKindH264Key
    case .delta: RemoteDesktopBinaryConstants.frameKindH264Delta
    case .jpeg: RemoteDesktopBinaryConstants.frameKindJpeg
    }
  }

  public static func frameKind(from byte: UInt8) -> RemoteDesktopFrame.Kind? {
    switch byte {
    case RemoteDesktopBinaryConstants.frameKindH264Config: .config
    case RemoteDesktopBinaryConstants.frameKindH264Key: .key
    case RemoteDesktopBinaryConstants.frameKindH264Delta: .delta
    case RemoteDesktopBinaryConstants.frameKindJpeg: .jpeg
    default: nil
    }
  }

  /// Encodes one `rd/video` packet into its exact 24-byte Big-Endian header + raw payload.
  public static func encodeVideoPacket(_ packet: RemoteDesktopVideoPacket) throws -> Data {
    guard (0...Int(RemoteDesktopBinaryConstants.maxDisplayIndex)).contains(packet.displayIndex) else {
      throw RemoteDesktopBinaryError.invalidDisplayIndex(packet.displayIndex)
    }
    guard (0...Int(UInt16.max)).contains(packet.width), (0...Int(UInt16.max)).contains(packet.height) else {
      throw RemoteDesktopBinaryError.invalidDimensions(width: packet.width, height: packet.height)
    }
    guard packet.payload.count <= RemoteDesktopBinaryConstants.maxVideoPayloadBytes else {
      throw RemoteDesktopBinaryError.payloadTooLarge(packet.payload.count)
    }

    var out = Data(capacity: RemoteDesktopBinaryConstants.videoHeaderBytes + packet.payload.count)
    out.append(RemoteDesktopBinaryConstants.videoProtocolVersion)
    out.append(frameKindByte(for: packet.kind))
    out.append(UInt8(packet.displayIndex))
    var flags: UInt8 = 0
    if packet.cursorIncluded { flags |= RemoteDesktopBinaryConstants.flagCursorIncluded }
    if packet.hardwareEncoded { flags |= RemoteDesktopBinaryConstants.flagHardwareEncoded }
    out.append(flags)
    appendBE(packet.seq, to: &out)
    appendBE(packet.timestampUs, to: &out)
    appendBE(UInt16(packet.width), to: &out)
    appendBE(UInt16(packet.height), to: &out)
    appendBE(UInt32(packet.payload.count), to: &out)
    out.append(packet.payload)
    return out
  }

  /// Decodes a complete single `rd/video` frame buffer.
  public static func decodeVideoPacket(_ data: Data) throws -> RemoteDesktopVideoPacket {
    guard data.count >= RemoteDesktopBinaryConstants.videoHeaderBytes else {
      throw RemoteDesktopBinaryError.truncatedFrame
    }
    let header = try parseVideoHeader(data)
    let total = RemoteDesktopBinaryConstants.videoHeaderBytes + Int(header.payloadLen)
    guard data.count == total else {
      throw RemoteDesktopBinaryError.truncatedFrame
    }
    let payloadStart = data.index(data.startIndex, offsetBy: RemoteDesktopBinaryConstants.videoHeaderBytes)
    let payload = header.payloadLen == 0 ? Data() : Data(data[payloadStart..<data.endIndex])
    return RemoteDesktopVideoPacket(
      kind: header.kind,
      displayIndex: Int(header.displayIndex),
      cursorIncluded: header.cursorIncluded,
      hardwareEncoded: header.hardwareEncoded,
      seq: header.seq,
      timestampUs: header.timestampUs,
      width: Int(header.width),
      height: Int(header.height),
      payload: payload
    )
  }

  struct ParsedVideoHeader {
    let kind: RemoteDesktopFrame.Kind
    let displayIndex: UInt8
    let cursorIncluded: Bool
    let hardwareEncoded: Bool
    let seq: UInt32
    let timestampUs: UInt64
    let width: UInt16
    let height: UInt16
    let payloadLen: UInt32
  }

  static func parseVideoHeader(_ buffer: Data, offset: Int = 0) throws -> ParsedVideoHeader {
    guard buffer.count - offset >= RemoteDesktopBinaryConstants.videoHeaderBytes else {
      throw RemoteDesktopBinaryError.truncatedFrame
    }
    let base = buffer.startIndex + offset
    let version = buffer[base]
    guard version == RemoteDesktopBinaryConstants.videoProtocolVersion else {
      throw RemoteDesktopBinaryError.invalidVersion(version)
    }
    let kindByte = buffer[base + 1]
    guard let kind = frameKind(from: kindByte) else {
      throw RemoteDesktopBinaryError.invalidFrameKind(kindByte)
    }
    let displayIndex = buffer[base + 2]
    guard displayIndex <= RemoteDesktopBinaryConstants.maxDisplayIndex else {
      throw RemoteDesktopBinaryError.invalidDisplayIndex(Int(displayIndex))
    }
    let flags = buffer[base + 3]
    let seq = readUInt32BE(buffer, at: base + 4)
    let timestampUs = readUInt64BE(buffer, at: base + 8)
    let width = readUInt16BE(buffer, at: base + 16)
    let height = readUInt16BE(buffer, at: base + 18)
    let payloadLen = readUInt32BE(buffer, at: base + 20)
    guard Int(payloadLen) <= RemoteDesktopBinaryConstants.maxVideoPayloadBytes else {
      throw RemoteDesktopBinaryError.payloadTooLarge(Int(payloadLen))
    }
    return ParsedVideoHeader(
      kind: kind,
      displayIndex: displayIndex,
      cursorIncluded: (flags & RemoteDesktopBinaryConstants.flagCursorIncluded) != 0,
      hardwareEncoded: (flags & RemoteDesktopBinaryConstants.flagHardwareEncoded) != 0,
      seq: seq,
      timestampUs: timestampUs,
      width: width,
      height: height,
      payloadLen: payloadLen
    )
  }

  /// Encodes one JSON object into `uint32 BE` length (`1...65_536`) + UTF-8 JSON bytes for `rd/control`.
  public static func encodeControlMessage(_ value: JSONValue) throws -> Data {
    guard case .object = value else {
      throw RemoteDesktopBinaryError.invalidControlJSON
    }
    let body = try JSONEncoder().encode(value)
    guard body.count >= 1, body.count <= RemoteDesktopBinaryConstants.maxControlMessageBytes else {
      throw RemoteDesktopBinaryError.invalidControlLength(body.count)
    }
    var out = Data(capacity: RemoteDesktopBinaryConstants.controlHeaderBytes + body.count)
    appendBE(UInt32(body.count), to: &out)
    out.append(body)
    return out
  }

  private static func appendBE(_ value: UInt16, to data: inout Data) {
    var be = value.bigEndian
    withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
  }

  private static func appendBE(_ value: UInt32, to data: inout Data) {
    var be = value.bigEndian
    withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
  }

  private static func appendBE(_ value: UInt64, to data: inout Data) {
    var be = value.bigEndian
    withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
  }

  static func readUInt16BE(_ data: Data, at index: Data.Index) -> UInt16 {
    (UInt16(data[index]) << 8) | UInt16(data[index + 1])
  }

  static func readUInt32BE(_ data: Data, at index: Data.Index) -> UInt32 {
    (UInt32(data[index]) << 24)
      | (UInt32(data[index + 1]) << 16)
      | (UInt32(data[index + 2]) << 8)
      | UInt32(data[index + 3])
  }

  static func readUInt64BE(_ data: Data, at index: Data.Index) -> UInt64 {
    (UInt64(readUInt32BE(data, at: index)) << 32) | UInt64(readUInt32BE(data, at: index + 4))
  }
}

/// Streaming reassembler for arbitrary byte chunks arriving over `rd/video`.
public struct RemoteDesktopVideoStreamDecoder: Sendable {
  private var buffer = Data()
  private var readOffset = 0

  public init() {}

  public mutating func push(_ chunk: Data) throws -> [RemoteDesktopVideoPacket] {
    if !chunk.isEmpty {
      if readOffset == buffer.count {
        buffer.removeAll(keepingCapacity: true)
        readOffset = 0
      }
      buffer.append(chunk)
    }

    var packets: [RemoteDesktopVideoPacket] = []
    while buffer.count - readOffset >= RemoteDesktopBinaryConstants.videoHeaderBytes {
      let header = try RemoteDesktopBinaryCodec.parseVideoHeader(buffer, offset: readOffset)
      let frameBytes = RemoteDesktopBinaryConstants.videoHeaderBytes + Int(header.payloadLen)
      guard buffer.count - readOffset >= frameBytes else { break }

      let payloadStart = buffer.startIndex + readOffset + RemoteDesktopBinaryConstants.videoHeaderBytes
      let payloadEnd = payloadStart + Int(header.payloadLen)
      let payload = header.payloadLen == 0 ? Data() : Data(buffer[payloadStart..<payloadEnd])
      readOffset += frameBytes
      packets.append(
        RemoteDesktopVideoPacket(
          kind: header.kind,
          displayIndex: Int(header.displayIndex),
          cursorIncluded: header.cursorIncluded,
          hardwareEncoded: header.hardwareEncoded,
          seq: header.seq,
          timestampUs: header.timestampUs,
          width: Int(header.width),
          height: Int(header.height),
          payload: payload
        ))
    }

    compactIfNeeded()
    return packets
  }

  public mutating func reset() {
    buffer.removeAll(keepingCapacity: false)
    readOffset = 0
  }

  private mutating func compactIfNeeded() {
    if readOffset == buffer.count {
      buffer.removeAll(keepingCapacity: buffer.count <= 256 * 1024)
      readOffset = 0
    } else if readOffset >= 65_536 && readOffset * 2 >= buffer.count {
      buffer = Data(buffer[(buffer.startIndex + readOffset)...])
      readOffset = 0
    }
  }
}

/// Streaming reassembler for 4-byte Big-Endian length-prefixed UTF-8 JSON frames over `rd/control`.
public struct RemoteDesktopControlDecoder: Sendable {
  private var buffer = Data()
  private var readOffset = 0

  public init() {}

  public mutating func push(_ chunk: Data) throws -> [JSONValue] {
    if !chunk.isEmpty {
      if readOffset == buffer.count {
        buffer.removeAll(keepingCapacity: true)
        readOffset = 0
      }
      buffer.append(chunk)
    }

    var messages: [JSONValue] = []
    while buffer.count - readOffset >= RemoteDesktopBinaryConstants.controlHeaderBytes {
      let lenIndex = buffer.startIndex + readOffset
      let length = Int(RemoteDesktopBinaryCodec.readUInt32BE(buffer, at: lenIndex))
      guard length >= 1, length <= RemoteDesktopBinaryConstants.maxControlMessageBytes else {
        throw RemoteDesktopBinaryError.invalidControlLength(length)
      }
      let frameBytes = RemoteDesktopBinaryConstants.controlHeaderBytes + length
      guard buffer.count - readOffset >= frameBytes else { break }

      let bodyStart = lenIndex + RemoteDesktopBinaryConstants.controlHeaderBytes
      let bodyEnd = bodyStart + length
      let body = Data(buffer[bodyStart..<bodyEnd])
      readOffset += frameBytes

      guard let decoded = try? JSONValue(parsing: body), case .object = decoded else {
        throw RemoteDesktopBinaryError.invalidControlJSON
      }
      if length > RemoteDesktopCursorImage.limit && decoded["type"] == "cursor.image" { continue }
      messages.append(decoded)
    }

    compactIfNeeded()
    return messages
  }

  public mutating func reset() {
    buffer.removeAll(keepingCapacity: false)
    readOffset = 0
  }

  private mutating func compactIfNeeded() {
    if readOffset == buffer.count {
      buffer.removeAll(keepingCapacity: buffer.count <= 65_536)
      readOffset = 0
    } else if readOffset >= 16_384 && readOffset * 2 >= buffer.count {
      buffer = Data(buffer[(buffer.startIndex + readOffset)...])
      readOffset = 0
    }
  }
}

// MARK: - Typed `rd/control` Messages

/// Control messages sent from viewer to host over the binary Data Lane `rd/control` stream.
public enum RemoteDesktopViewerToHostControl: Hashable, Sendable {
  case input(RemoteDesktopInputEvent)
  case inputReleaseAll
  case videoAck(seq: Int, recvAtUs: Int64? = nil, bytes: Int? = nil, decodeMs: Double? = nil)
  case videoPause(paused: Bool)
  case videoRequestKeyframe
  case sessionSetQuality(RemoteDesktopQuality)
  case sessionSelectDisplay(displayIndex: Int)
  case sessionSetMode(RemoteDesktopMode)
  case sessionSetLocalCursor(localCursor: Bool)
  case sessionTakeOver
  case sessionSetPrivacy(on: Bool)
  case audioMute(on: Bool)
  case sessionPing(id: Int, sentAtMs: Int64)
  case clipboard(RemoteDesktopClipboardPart)
  case clipboardTarget(Int)

  public var json: JSONValue {
    switch self {
    case .input(let event):
      return ["type": "input", "event": event.json]
    case .inputReleaseAll:
      return ["type": "input.releaseAll"]
    case .videoAck(let seq, let recvAtUs, let bytes, let decodeMs):
      var obj: JSONObject = ["type": "video.ack", "seq": .int(seq)]
      if let recvAtUs, recvAtUs >= 0 { obj["recvAtUs"] = .int(Int(recvAtUs)) }
      if let bytes, bytes > 0 { obj["bytes"] = .int(bytes) }
      if let decodeMs, decodeMs.isFinite { obj["decodeMs"] = .double(decodeMs) }
      return .object(obj)
    case .videoPause(let paused):
      return ["type": "video.pause", "paused": .bool(paused)]
    case .videoRequestKeyframe:
      return ["type": "video.requestKeyframe"]
    case .sessionSetQuality(let quality):
      return ["type": "session.setQuality", "quality": .string(quality.rawValue)]
    case .sessionSelectDisplay(let displayIndex):
      return ["type": "session.selectDisplay", "displayIndex": .int(displayIndex)]
    case .sessionSetMode(let mode):
      return ["type": "session.setMode", "mode": .string(mode.rawValue)]
    case .sessionSetLocalCursor(let localCursor):
      return ["type": "session.setLocalCursor", "localCursor": .bool(localCursor)]
    case .sessionSetPrivacy(let on):
      return ["type": "session.setPrivacy", "on": .bool(on)]
    case .audioMute(let on):
      return ["type": "audio.mute", "on": .bool(on)]
    case .sessionTakeOver:
      return ["type": "session.takeOver"]
    case .sessionPing(let id, let sentAtMs):
      return ["type": "session.ping", "id": .int(id), "sentAtMs": .int(Int(sentAtMs))]
    case .clipboard(let part):
      return part.json
    case .clipboardTarget(let id):
      return ["type": "clipboard.target", "id": .int(id)]
    }
  }
}

/// Control messages sent from host to viewer over the binary Data Lane `rd/control` stream.
public enum RemoteDesktopHostToViewerControl: Hashable, Sendable {
  case sessionReady(
    viewerId: String,
    mode: RemoteDesktopMode?,
    displays: [RemoteDesktopDisplay]?,
    activeDisplayIndex: Int,
    codec: RemoteDesktopCodec,
    hardware: Bool,
    width: Int,
    height: Int,
    activeController: RemoteDesktopControllerInfo?,
    agentOperator: RemoteDesktopAgentOperator?,
    /// The computer shares its clipboard with the device that controls it.
    clipboard: Bool,
    capabilities: RemoteDesktopCapabilities
  )
  case displaysChanged(displays: [RemoteDesktopDisplay], activeDisplayIndex: Int)
  case cursorState(RemoteDesktopCursorState)
  case cursorImage(RemoteDesktopCursorImage)
  case modeChanged(viewerId: String, mode: RemoteDesktopMode, activeController: RemoteDesktopControllerInfo?)
  case privacyChanged(RemoteDesktopPrivacy.State, removable: Bool)
  case audioMute(RemoteDesktopMuteThere.Status)
  case notice(code: RemoteDesktopNoticeCode, rawCode: String, message: String, afterSeq: Int? = nil)
  case sessionStats(RemoteDesktopSessionStats)
  case sessionClosed(viewerId: String, reason: RemoteDesktopCloseReason, rawReason: String)
  case sessionPong(id: Int, sentAtMs: Int64, hostTimeMs: Int64)
  case clipboard(RemoteDesktopClipboardPart)
  /// Something was copied there that is too long to be carried over.
  case clipboardLong
  public enum ImageStatus: String, Sendable { case large, stored, pasted }
  case clipboardImage(ImageStatus, id: Int?)
  case unknown(type: String)

  public init?(json value: JSONValue) {
    guard case .object(let obj) = value, let type = obj["type"]?.stringValue else { return nil }
    switch type {
    case "session.ready":
      guard let viewerId = obj["viewerId"]?.stringValue else { return nil }
      let mode = obj["mode"]?.stringValue.flatMap(RemoteDesktopMode.init(rawValue:))
      let displays: [RemoteDesktopDisplay]? =
        if case .array(let items)? = obj["displays"] {
          items.compactMap { try? $0.decode(as: RemoteDesktopDisplay.self) }
        } else {
          nil
        }
      let activeDisplayIndex = obj["activeDisplayIndex"]?.intValue ?? 0
      let codec = obj["codec"]?.stringValue.flatMap(RemoteDesktopCodec.init(rawValue:)) ?? .h264
      let hardware = obj["hardware"]?.boolValue ?? obj["hardwareEncoder"]?.boolValue ?? false
      let width = obj["width"]?.intValue ?? 0
      let height = obj["height"]?.intValue ?? 0
      let activeController: RemoteDesktopControllerInfo? =
        if let raw = obj["activeController"], raw != .null {
          try? raw.decode(as: RemoteDesktopControllerInfo.self)
        } else {
          nil
        }
      let agentOperator: RemoteDesktopAgentOperator? =
        if let raw = obj["agentOperator"], raw != .null {
          try? raw.decode(as: RemoteDesktopAgentOperator.self)
        } else {
          nil
        }
      self = .sessionReady(
        viewerId: viewerId,
        mode: mode,
        displays: displays,
        activeDisplayIndex: activeDisplayIndex,
        codec: codec,
        hardware: hardware,
        width: width,
        height: height,
        activeController: activeController,
        agentOperator: agentOperator,
        clipboard: obj["clipboard"]?.boolValue == true,
        capabilities: RemoteDesktopCapabilities(obj["capabilities"])
      )

    case "displays.changed":
      guard case .array(let items)? = obj["displays"] else { return nil }
      let displays = items.compactMap { try? $0.decode(as: RemoteDesktopDisplay.self) }
      let activeDisplayIndex = obj["activeDisplayIndex"]?.intValue ?? 0
      self = .displaysChanged(displays: displays, activeDisplayIndex: activeDisplayIndex)

    case "audio.mute.state":
      guard let status = RemoteDesktopMuteThere.Status(obj) else { return nil }
      self = .audioMute(status)

    case "cursor.image":
      guard let image = RemoteDesktopCursorImage(obj) else { return nil }
      self = .cursorImage(image)

    case "cursor.state":
      guard let x = obj["x"]?.numberValue, let y = obj["y"]?.numberValue else { return nil }
      let visible = obj["visible"]?.boolValue ?? true
      let shape = obj["shape"]?.stringValue.flatMap(RemoteDesktopCursorState.Shape.init(rawValue:)) ?? .arrow
      self = .cursorState(
        .init(
          x: x, y: y, visible: visible, shape: shape,
          image: RemoteDesktopCursorImage.identifier(obj["image"])))

    case "mode.changed":
      guard let viewerId = obj["viewerId"]?.stringValue,
        let mode = obj["mode"]?.stringValue.flatMap(RemoteDesktopMode.init(rawValue:))
      else { return nil }
      let controller: RemoteDesktopControllerInfo? =
        if let raw = obj["activeController"], raw != .null {
          try? raw.decode(as: RemoteDesktopControllerInfo.self)
        } else {
          nil
        }
      self = .modeChanged(viewerId: viewerId, mode: mode, activeController: controller)

    case "privacy.changed":
      let state = obj["state"]?.stringValue.flatMap(RemoteDesktopPrivacy.State.init(rawValue:)) ?? .off
      self = .privacyChanged(state, removable: obj["removable"]?.boolValue ?? false)

    case "notice":
      guard let rawCode = obj["code"]?.stringValue else { return nil }
      let code = RemoteDesktopNoticeCode(rawValue: rawCode) ?? .unknown
      let message = obj["message"]?.stringValue ?? ""
      self = .notice(code: code, rawCode: rawCode, message: message, afterSeq: obj["afterSeq"]?.intValue)

    case "session.stats":
      guard let stats = try? value.decode(as: RemoteDesktopSessionStats.self) else { return nil }
      self = .sessionStats(stats)

    case "session.closed":
      let viewerId = obj["viewerId"]?.stringValue ?? ""
      let rawReason = obj["reason"]?.stringValue ?? ""
      let reason = RemoteDesktopCloseReason(rawValue: rawReason) ?? .unknown
      self = .sessionClosed(viewerId: viewerId, reason: reason, rawReason: rawReason)

    case "session.pong":
      guard let id = obj["id"]?.intValue else { return nil }
      let sentAtMs = Self.int64(obj["sentAtMs"]) ?? 0
      let hostTimeMs = Self.int64(obj["hostTimeMs"]) ?? 0
      self = .sessionPong(id: id, sentAtMs: sentAtMs, hostTimeMs: hostTimeMs)

    case "clipboard":
      guard let part = RemoteDesktopClipboardPart(json: obj) else { return nil }
      self = .clipboard(part)

    case "clipboard.image":
      guard let raw = obj["status"]?.stringValue, let status = ImageStatus(rawValue: raw) else { return nil }
      let id = obj["id"]?.intValue
      if let id {
        guard UInt32(exactly: id) != nil else { return nil }
      } else if status != .large || obj["id"] != nil {
        return nil
      }
      self = .clipboardImage(status, id: id)

    case "clipboard.long":
      self = .clipboardLong

    default:
      self = .unknown(type: type)
    }
  }

  private static func int64(_ value: JSONValue?) -> Int64? {
    if let i = value?.intValue { return Int64(i) }
    if let n = value?.numberValue, n.isFinite { return Int64(n) }
    return nil
  }
}

// MARK: - Immediate Receive-Ack Backpressure Scheduler

/// Schedules immediate receive-acks on video packet arrival and defers only when decoder queue
/// backlog exceeds `maxQueueDepth` (default 2 frames).
public struct RemoteDesktopReceiveAckScheduler: Sendable {
  public static let timeOrigin = ContinuousClock.now

  public struct Ack: Hashable, Sendable {
    public var seq: Int
    public var recvAtUs: Int64
    public var bytes: Int

    public init(seq: Int, recvAtUs: Int64, bytes: Int) {
      self.seq = seq
      self.recvAtUs = recvAtUs
      self.bytes = bytes
    }
  }

  public let maxQueueDepth: Int
  private var deferred: [Ack] = []

  public init(maxQueueDepth: Int = RemoteDesktopBinaryConstants.maxDecoderQueueBeforeAckDefer) {
    self.maxQueueDepth = max(0, maxQueueDepth)
  }

  public var deferredCount: Int { deferred.count }

  /// Handles a newly received video packet. Returns acks to transmit immediately (typically `[ack]`,
  /// or `[]` if `decoderQueueDepth > maxQueueDepth` so ack is deferred to exert gentle backpressure).
  public mutating func onPacketReceived(
    seq: Int,
    recvAtUs: Int64,
    bytes: Int,
    decoderQueueDepth: Int
  ) -> [Ack] {
    let ack = Ack(seq: seq, recvAtUs: recvAtUs, bytes: bytes)
    if decoderQueueDepth <= maxQueueDepth {
      if deferred.isEmpty {
        return [ack]
      }
      var ready = deferred
      deferred.removeAll(keepingCapacity: true)
      ready.append(ack)
      return ready
    }
    // Keep queue bounded so stalled decoders never grow memory unboundedly.
    if deferred.count >= 64 {
      deferred.removeFirst()
    }
    deferred.append(ack)
    return []
  }

  /// Flushes deferred receive-acks once `decoderQueueDepth` drops back to `<= maxQueueDepth`.
  public mutating func onDecoderQueueDrained(decoderQueueDepth: Int) -> [Ack] {
    guard decoderQueueDepth <= maxQueueDepth, !deferred.isEmpty else { return [] }
    let ready = deferred
    deferred.removeAll(keepingCapacity: true)
    return ready
  }

  public mutating func reset() {
    deferred.removeAll(keepingCapacity: false)
  }
}

// MARK: - Binary Viewer Session (`rd/control` + `rd/video` over `ClientDataLane`)

/// Parameters passed when opening a binary Data Lane Remote Desktop viewer session.
public struct RemoteDesktopBinaryOpenParams: Hashable, Sendable {
  public var mode: RemoteDesktopMode
  public var takeOver: Bool
  /// The viewer whose place this one takes without the user asking (`RemoteDesktopControlClaim`).
  /// Computers that do not read it are not told; one that does is not asked to `takeOver` as well.
  public var replaces: String?
  public var quality: RemoteDesktopQuality?
  public var codec: RemoteDesktopCodec?
  public var displayIndex: Int?
  /// Has the computer swap Ctrl and its own shortcut key. The phone draws the computer's keys, so
  /// it always says no: left out, the computer follows its own setting, which starts out on.
  public var mapPrimaryModifier: Bool
  public var localCursor: Bool?
  /// This device can take part in sharing the clipboard.
  public var clipboard: Bool
  public var bypassP2pBackoff: Bool

  public init(
    mode: RemoteDesktopMode = .control,
    takeOver: Bool = false,
    replaces: String? = nil,
    quality: RemoteDesktopQuality? = nil,
    codec: RemoteDesktopCodec? = nil,
    displayIndex: Int? = nil,
    mapPrimaryModifier: Bool = false,
    localCursor: Bool? = true,
    clipboard: Bool = false,
    bypassP2pBackoff: Bool = false
  ) {
    self.mode = mode
    self.takeOver = takeOver
    self.replaces = replaces
    self.quality = quality
    self.codec = codec
    self.displayIndex = displayIndex
    self.mapPrimaryModifier = mapPrimaryModifier
    self.localCursor = localCursor
    self.clipboard = clipboard
    self.bypassP2pBackoff = bypassP2pBackoff
  }
}

/// Inbound lifecycle, control, and binary video events emitted by `RemoteDesktopBinarySession`.
public enum RemoteDesktopBinaryInbound: Sendable {
  public enum Phase: Hashable, Sendable {
    case connecting
    case p2p
    case live
  }

  case phase(Phase, routeKind: RemoteDesktopRouteKind?)
  case control(RemoteDesktopHostToViewerControl)
  case video(RemoteDesktopVideoPacket)
  /// A revocable media picture, counted until its decoder callback completes.
  case mediaVideo(RDMediaDecodeJob)
  /// Drop decoder references, leaving the last displayed picture in place.
  case mediaOverflow
  /// A nil override restores the route of the reliable video stream.
  case mediaRoute(RemoteDesktopRouteKind?)
  /// The picture ended even if control is still open and has not said why.

  case videoEnded
  /// Older host without `"data-lane"` on a non-official-relay route; caller may fall back to legacy RPC.
  case fallbackRpc(routeKind: RemoteDesktopRouteKind)
  /// The picture has stopped, and the computer is asked whether it ended it. `closed` says what came of it.
  case asking
  case error(HostRequestError)
  /// `transportDropped` says that a connection went rather than that somebody ended the picture: its
  /// own by `routeKind`, or without one the session's, before the picture had a way. `reason` is the
  /// computer's, which is `hostDisconnected` too when it turned the picture away because somebody
  /// there had ended the one before.
  case closed(reason: RemoteDesktopCloseReason?, transportDropped: Bool, routeKind: RemoteDesktopRouteKind?)
}

/// Manages one binary Remote Desktop viewer session (`rd/control` + `rd/video`) over an encrypted
/// `ClientDataLane`, enforcing strict `.noCommunity` policy: Direct/LAN, P2P, a self-hosted or paid
/// Official Relay Pro and a sponsor's node the user agreed to, tried side by side as `RDViewerRace`
/// says. The Community Sponsored Pool and the main relay are strictly excluded.
public final class RemoteDesktopBinarySession: Sendable {
  /// The way a picture came, which one that takes its place tries first.
  public struct Route: Sendable {
    fileprivate let way: RDViewerWay
    /// The node it led through.
    public let node: RDNode?
    fileprivate var isSwitch = false

    /// A deliberate switch must either reach this exact route or report failure.
    public static func switching(to node: RDNode) -> Self {
      Self(way: .node, node: node, isSwitch: true)
    }
  }

  /// Repeats share the first down's fate. A real up completes the pair even before it drains.
  final class KeyPress: Sendable {
    enum Stage { case queued, started, cancelled }
    private let stage = Mutex(Stage.queued)

    func begin() -> Bool {
      stage.withLock {
        guard $0 != .cancelled else { return false }
        $0 = .started
        return true
      }
    }

    func needsRelease() -> Bool {
      stage.withLock { value in
        defer { value = .cancelled }
        return value == .started
      }
    }
  }

  struct Outbound: Sendable {
    let message: RemoteDesktopViewerToHostControl
    var shortcutRevision: Int?
    var sent: (@Sendable (Bool) -> Void)?
    var focus: Int?
    var pasteWindow: Int?
    var finishesText: Int?
    var inputGeneration: Int?
    var press: KeyPress?
  }

  /// The computer's viewer for this session, on one of the ways there.
  private struct VideoBinding: Equatable {
    var limited: Bool
    var displayGeneration: Int
  }

  private struct Viewer {
    let path: RDViewerDial.Path
    let ownsLane: Bool
    /// What it was opened for.
    let mode: RemoteDesktopMode
    var control: MuxStream?
    var video: MuxStream?
    var videoBinding: VideoBinding?
    var displayGeneration = 0
    var replacingVideo: Task<Void, Never>?
    var readingVideo: Task<Void, Never>?
    var hasVideo: Bool { replacingVideo != nil || (video?.isClosed == false && video?.isRemoteEnded == false) }
    var offersAudio = false
    var offersMute = false
    var offersLiteral = false
    var audio: MuxStream?
    var clip: MuxStream?
    var images = false
    var controls = false
    var locked = false
    var permissionLost = false
    var shortcutRevision = 0
    var acceptsShortcuts: Bool { controls && !locked && !permissionLost }
    var focus = 0
    var sentFocus = 0
    var writtenFocus = 0
    var inputGeneration = 0
    var heldKeys: [String: KeyPress] = [:]
    var pasteWindow = 0
    var pendingText: Int?
    /// What goes to the computer, in order.
    var outbound: AsyncStream<Outbound>.Continuation?
    let media: RDMediaSession?
    var mediaRoute: RemoteDesktopRouteKind?

    func send(_ item: Outbound) {
      guard let outbound else { return }
      if let media { media.write(item) } else { outbound.yield(item) }
    }
    var isLive = false
    /// How `control` closed before it was live.
    var closing: Closing?

    func close() {
      media?.stop()
      replacingVideo?.cancel()
      readingVideo?.cancel()
      outbound?.finish()
      clip?.cancel()
      audio?.cancel()
      video?.cancel()
      control?.cancel()
      if ownsLane { path.lane.close() }
    }
  }

  /// How a stream of a viewer closed, or why it did not open.
  private struct Closing: Error {
    var error: HostRequestError?
    var wasOpen = false
    /// Whether the connection stayed.
    var hasLine: Bool
  }

  /// What becomes of a viewer without its streams.
  private enum Fate {
    /// Its line went.
    case lost
    /// The computer ended it, with its reason if it gave one, or this device may not have it any more.
    case ended(RemoteDesktopCloseReason?)
    case refused(HostRequestError)
  }

  /// What the log hears of an opening.
  private struct Opening {
    let clock: RemoteDesktopWatchdogClock
    let start: Duration
    /// Whether it brings back a picture that went.
    let isAgain: Bool
    let stages: ClientDataLane.Stages
    let dial: RDViewerDial

    var passed: Duration { clock.now() - start }
    var ways: TraceLine { "\(dial.trace(missing: stages.missing)); \(DeviceNetwork.current.trace)" }
  }

  private struct State {
    var closed = false
    var receivedServerClose = false
    var opening: Opening?
    /// When the first picture came.
    var pictureAt: Duration?
    /// Asks whether the computer still answers where the picture was opened, as one that ended the
    /// picture itself does.
    var hostAnswers: (@Sendable () async -> Bool)?
    /// Whether the computer reads which viewer another takes the place of.
    var readsReplaces = false
    var stages: ClientDataLane.Stages?
    var begun: Set<ClientDataLane.DialStage> = []
    var viewer: Viewer?
    var mediaVisible = true
    var quality: RemoteDesktopQuality?
    var viewerIds: [String] = []
    /// Those of them the computer was told such a viewer for.
    var replacing: Set<String> = []
    /// The viewer that one opened after this session takes the place of.
    var toReplace: String?
    var route: Route?
    var routeKind: RemoteDesktopRouteKind?
    /// What was set before the desktop was open, which each viewer opened for it hears.
    var early: [RemoteDesktopViewerToHostControl] = []
    /// The mode that was set by then, which the next viewer is opened for: asked for afterwards, it
    /// would undo what the computer's owner did to the one before.
    var mode: RemoteDesktopMode?
    var tasks: [Task<Void, Never>] = []
  }

  private static let maxEarly = 128

  public let events: AsyncStream<RemoteDesktopBinaryInbound>

  private let eventContinuation: AsyncStream<RemoteDesktopBinaryInbound>.Continuation
  private let log: @Sendable (TraceLine) -> Void
  private let state = Mutex(State())

  public typealias NetworkCost = @Sendable () -> (isExpensive: Bool, isConstrained: Bool)
  private let networkCost: NetworkCost

  private let mediaSystem: (any RDMediaSystem)?
  private let mediaClock: RemoteDesktopWatchdogClock

  private init(
    log: @escaping @Sendable (TraceLine) -> Void, mediaSystem: (any RDMediaSystem)?,
    mediaClock: RemoteDesktopWatchdogClock = .continuous, networkCost: @escaping NetworkCost = { (false, false) }
  ) {
    self.networkCost = networkCost
    self.mediaSystem = mediaSystem
    self.mediaClock = mediaClock
    (self.events, self.eventContinuation) = AsyncStream.makeStream(of: RemoteDesktopBinaryInbound.self)
    self.log = log
  }

  /// The viewers the computer had for this session, one after another as their lines broke.
  public var viewerIds: [String] { state.withLock { $0.viewerIds } }

  /// The viewer that one opened in the place of this session's names (`RemoteDesktopControlClaim`):
  /// the one that was open. As long as none is, it is the one before this session, or else the first
  /// that the computer may have heard of.
  public var viewerToReplace: String? { state.withLock { $0.toReplace } }

  /// Whether the computer was told which viewer this one takes the place of.
  public func isReplacing(_ viewerId: String) -> Bool { state.withLock { $0.replacing.contains(viewerId) } }

  /// The stages it came to, in the order of their ways, as several go on at once. Kept after close
  /// for hosts that reject a stream without returning a diagnosis.
  public var dialStages: [ClientDataLane.DialStage] {
    let begun = state.withLock { $0.begun }
    return ClientDataLane.DialStage.allCases.filter(begun.contains)
  }

  public var rdNodeName: String? { state.withLock { $0.route?.node?.name } }

  /// Check the host's offer, independent of which route is currently carrying video.
  public var legacyVideo: Bool {
    state.withLock { $0.viewer?.path.lane.welcomeFeatures.contains(RemoteDesktopBinaryConstants.mediaFeature) == false }
  }

  /// The media viewer receipts a configuration before holding it for a matching keyframe.
  public var acknowledgesConfiguration: Bool { state.withLock { $0.viewer?.media != nil } }

  /// The way it got through, once it has.
  public var route: Route? { state.withLock { $0.route } }

  /// The track may be direct even when control uses a dedicated node.
  public var videoRoute: RemoteDesktopRouteKind? {
    state.withLock { $0.viewer?.mediaRoute ?? $0.routeKind }
  }

  public var routeKind: RemoteDesktopRouteKind? {
    state.withLock { $0.routeKind }
  }

  public var isClosed: Bool {
    state.withLock { $0.closed }
  }

  /// Closing starts before the host can answer whether it ended the picture.
  var canSwitchNode: Bool {
    state.withLock {
      !$0.closed && !$0.receivedServerClose && $0.viewer?.isLive == true && $0.viewer?.closing == nil
    }
  }

  /// Opens a new binary Remote Desktop session against `remote`, strictly enforcing `.noCommunity`.
  /// `last` is the way of the picture it takes the place of, which is tried before the others.
  /// A sponsor's node is used where `isNodeApproved` says that the user agreed to it before, or
  /// once `approveNode` asked them, which waits until the other ways had their time.
  public static func open(
    via remote: RemoteChannel,
    params: RemoteDesktopBinaryOpenParams = RemoteDesktopBinaryOpenParams(),
    after last: Route? = nil,
    approveNode: (@Sendable (RDNode) async -> Bool)? = nil,
    isNodeApproved: @escaping @Sendable (RDNode) async -> Bool = { _ in false },
    networkCost: @escaping NetworkCost = { (false, false) }
  ) -> RemoteDesktopBinarySession {
    open(
      via: remote, params: params, after: last, approvalTimeout: RDViewerBinding.approvalTimeout,
      approveNode: approveNode, isNodeApproved: isNodeApproved, networkCost: networkCost)
  }

  static func open(
    via remote: RemoteChannel,
    params: RemoteDesktopBinaryOpenParams = RemoteDesktopBinaryOpenParams(),
    after last: Route? = nil,
    approvalTimeout: Duration,
    keepalive: ClientDataLane.Keepalive = .desktop,
    approveNode: (@Sendable (RDNode) async -> Bool)? = nil,
    isNodeApproved: @escaping @Sendable (RDNode) async -> Bool = { _ in false },
    log: @escaping @Sendable (TraceLine) -> Void = { $0.write() },
    networkCost: @escaping NetworkCost = { (false, false) }
  ) -> RemoteDesktopBinarySession {
    let session = RemoteDesktopBinarySession(log: log, mediaSystem: remote.desktopMedia, networkCost: networkCost)
    let consent = approveNode.map {
      RDNodeWay.Consent(isGiven: isNodeApproved, ask: $0, timeout: approvalTimeout)
    }
    let task = Task<Void, Never> { [weak session] in
      guard let session else { return }
      await session.runDial(remote: remote, params: params, after: last, keepalive: keepalive, consent: consent)
    }
    session.registerTask(task)
    return session
  }

  /// Attaches a binary Remote Desktop session directly to an already-open `ClientDataLane`
  /// (useful for loopback integration tests or caller-owned lanes).
  public static func attach(
    lane: ClientDataLane,
    params: RemoteDesktopBinaryOpenParams = RemoteDesktopBinaryOpenParams(),
    ownsLane: Bool = false
  ) -> RemoteDesktopBinarySession {
    let path = RDViewerDial.Path(way: lane.routeKind.way, viewerId: generateViewerId(), lane: lane)
    return attach(path: path, params: params, ownsLane: ownsLane)
  }

  static func attach(
    path: RDViewerDial.Path, params: RemoteDesktopBinaryOpenParams, ownsLane: Bool,
    mediaSystem: (any RDMediaSystem)? = nil, mediaClock: RemoteDesktopWatchdogClock = .continuous,
    networkCost: @escaping NetworkCost = { (false, false) }
  ) -> RemoteDesktopBinarySession {
    let session = RemoteDesktopBinarySession(
      log: { $0.write() }, mediaSystem: mediaSystem, mediaClock: mediaClock, networkCost: networkCost)
    let task = Task<Void, Never> { [weak session] in
      guard let session else { return }
      do {
        try await session.open(on: path, ownsLane: ownsLane, params: params)
      } catch let closing as Closing {
        let error = closing.error?.markingRemoteDesktopRelayRestrictedIfNeeded()
        session.end(error.map { .error($0) } ?? .closed(reason: nil, transportDropped: true, routeKind: nil))
      } catch {
        session.close()
      }
    }
    session.registerTask(task)
    return session
  }

  /// Inactive and locked windows give up the optional track even before entering the background.
  public func setMediaVisible(_ visible: Bool) {
    state.withLock { state in
      state.mediaVisible = visible
      state.viewer?.media?.setVisible(visible)
    }
  }

  /// Queues a fire-and-forget `rd/control` message to be written in strict FIFO order. Input is
  /// lost while no viewer is there: a click must not come long after it was made.
  public func send(_ message: RemoteDesktopViewerToHostControl) {
    state.withLock { state in
      guard !state.closed else { return }
      if case .sessionSetQuality(let value) = message { state.quality = value }
      var item = Outbound(message: message)
      if case .input(let event) = message {
        switch event {
        case .key(let code, .up, _, _):
          state.viewer?.heldKeys[code] = nil
        case .mouseButton(_, .up, _, _, _, _):
          break
        default:
          item.inputGeneration = state.viewer?.inputGeneration
          if case .key(let code, .down, _, _) = event {
            let press = state.viewer?.heldKeys[code] ?? KeyPress()
            state.viewer?.heldKeys[code] = press
            item.press = press
          }
        }
      }
      if message.changesClipboardFocus, state.viewer?.outbound != nil {
        state.viewer?.focus &+= 1
        item.focus = state.viewer?.focus
      }
      state.viewer?.send(item)
      guard state.viewer?.isLive != true else { return }
      if case .sessionSetMode(let mode) = message {
        state.mode = mode
      } else if message.isSetting, state.early.count < Self.maxEarly {
        state.early.append(message)
      }
    }
    if case .sessionSetQuality = message { refreshVideoLimit() }
  }

  /// Focus stays on this page. Do not disturb the pointer or completed keyboard pairs.
  public func releaseKeyboardKeys(_ releases: [RemoteDesktopInputEvent]) {
    state.withLock { state in
      for event in releases {
        guard case .key(let code, .up, _, _) = event,
          state.viewer?.heldKeys.removeValue(forKey: code)?.needsRelease() == true
        else { continue }
        state.viewer?.send(Outbound(message: .input(event)))
      }
    }
  }

  /// A lost target invalidates even the input waiting for the first byte of transport credit.
  public func discardInputs() {
    state.withLock {
      $0.viewer?.inputGeneration &+= 1
      $0.viewer?.heldKeys.removeAll()
    }
  }

  /// The reader can learn about a lock or a loss of control before the UI handles its notice.
  var canSendShortcuts: Bool {
    guard let id = clipboardViewer else { return false }
    return state.withLock { $0.viewer?.path.viewerId == id && $0.viewer?.acceptsShortcuts == true }
  }

  /// Whether the active viewer's host advertised `input.literal`.
  public var supportsLiteralInput: Bool {
    state.withLock { $0.viewer?.offersLiteral == true }
  }

  /// Queue all edges for one viewer together, including the releases. Like other new input,
  /// a shortcut prevents a pending image from pasting at a later focus.
  func sendShortcut(_ events: [RemoteDesktopInputEvent]) -> Bool {
    guard !events.isEmpty, let id = clipboardViewer else { return false }
    return state.withLock { state in
      guard !state.closed, !state.receivedServerClose, let viewer = state.viewer,
        viewer.path.viewerId == id, viewer.acceptsShortcuts, viewer.closing == nil, viewer.outbound != nil
      else { return false }
      state.viewer?.focus &+= 1
      let focus = state.viewer?.focus
      for (index, event) in events.enumerated() {
        viewer.send(
          Outbound(
            message: .input(event), shortcutRevision: viewer.shortcutRevision,
            focus: index == events.count - 1 ? focus : nil))
      }
      return true
    }
  }

  /// Stale presses must not resume when the screen returns. The writer still releases held keys.
  public func cancelShortcutPresses() {
    state.withLock { $0.viewer?.shortcutRevision &+= 1 }
  }

  var clipboardViewer: String? {
    guard let viewer = state.withLock({ $0.closed || $0.receivedServerClose ? nil : $0.viewer }),
      viewer.isLive, viewer.closing == nil, !viewer.path.lane.isClosed,
      viewer.control?.isClosed == false, viewer.control?.isRemoteEnded == false,
      viewer.hasVideo
    else { return nil }
    return viewer.path.viewerId
  }

  func openClipboard(for id: String) async throws -> MuxStream {
    guard clipboardViewer == id, let viewer = state.withLock({ $0.viewer }),
      viewer.path.viewerId == id, viewer.images, viewer.clip == nil
    else { throw CancellationError() }
    let stream = try await viewer.path.lane.openStream(
      target: .plugin(
        pluginId: RemoteDesktopBinaryConstants.pluginId, channel: RemoteDesktopBinaryConstants.clipChannel),
      initWindow: 32_768, meta: ["viewerId": .string(id), "v": 1])
    let accepted = state.withLock { state in
      guard !Task.isCancelled, !state.closed, !state.receivedServerClose, state.viewer?.path.viewerId == id,
        state.viewer?.images == true, state.viewer?.clip == nil, state.viewer?.closing == nil
      else { return false }
      state.viewer?.clip = stream
      return true
    }
    guard accepted, clipboardViewer == id else {
      stream.cancel()
      throw CancellationError()
    }
    return stream
  }

  func canShareImage(on stream: MuxStream) -> Bool {
    guard !stream.isClosed, !stream.isRemoteEnded, let id = clipboardViewer else { return false }
    return state.withLock {
      $0.viewer?.path.viewerId == id && $0.viewer?.clip === stream && $0.viewer?.images == true
        && $0.viewer?.controls == true && $0.viewer?.locked == false
    }
  }

  /// The reader may already know about a lock before the UI receives its notice.
  var clipboardUnlocked: Bool { state.withLock { $0.viewer?.locked == false } }

  var acceptsKeyboardPaste: Bool {
    state.withLock { $0.viewer?.images == true && $0.viewer?.controls == true && $0.viewer?.locked == false }
  }

  var clipboardFocus: Int { state.withLock { $0.viewer?.focus ?? 0 } }

  /// Clipboard text and synthetic shortcuts belong to this window. A delayed click is ordinary
  /// input in the same window, so it must not revoke an earlier paste while the transport drains.
  func sendPaste(
    _ message: RemoteDesktopViewerToHostControl, viewer id: String, focus: Int? = nil, change: Int? = nil
  ) {
    state.withLock { state in
      guard !state.closed, !state.receivedServerClose, let viewer = state.viewer, viewer.path.viewerId == id,
        viewer.isLive, viewer.controls, !viewer.locked, viewer.images, focus == nil || focus == viewer.focus
      else { return }
      var item = Outbound(message: message, pasteWindow: viewer.pasteWindow)
      if let change, case .clipboard(let part) = message {
        state.viewer?.pendingText = change
        if part.part + 1 == part.parts { item.finishesText = change }
      }
      viewer.send(item)
    }
  }

  /// An unsent text must be read again on the next explicit gesture.
  func endPasteWindow(for id: String) -> Int? {
    state.withLock { state in
      guard state.viewer?.path.viewerId == id else { return nil }
      state.viewer?.pasteWindow &+= 1
      defer { state.viewer?.pendingText = nil }
      return state.viewer?.pendingText
    }
  }

  /// A click or release of all input must reach the host before a blocked image can trigger a paste.
  func clipboardInputSent(after pending: Int?) -> Bool {
    state.withLock {
      guard let viewer = $0.viewer else { return false }
      return viewer.sentFocus == viewer.focus && (pending.map { viewer.writtenFocus > $0 } ?? true)
    }
  }

  /// The marker must actually leave on the ordered control stream before the binary offer.
  func targetClipboard(_ id: Int, on stream: MuxStream, sent: @escaping @Sendable (Bool) -> Void) {
    let queued = state.withLock { state in
      guard let viewer = state.viewer, viewer.clip === stream, viewer.outbound != nil else { return false }
      viewer.send(Outbound(message: .clipboardTarget(id), sent: sent))
      return true
    }
    if !queued { sent(false) }
  }

  /// A ready message can precede the video acknowledgement or come from a losing route.
  /// Only the path that actually opened both streams can carry its viewer's sound.
  var audioPath: RDViewerDial.Path? {
    guard let viewer = state.withLock({ $0.closed || $0.receivedServerClose ? nil : $0.viewer }),
      viewer.isLive, viewer.offersAudio, viewer.closing == nil, !viewer.path.lane.isClosed,
      viewer.control?.isClosed == false, viewer.hasVideo
    else { return nil }
    return viewer.path
  }

  var offersMute: Bool { state.withLock { $0.viewer?.offersMute == true } }

  func openAudio(for viewerId: String) async throws -> MuxStream {
    guard let path = audioPath, path.viewerId == viewerId else { throw CancellationError() }
    let stream = try await path.lane.openStream(
      target: .plugin(
        pluginId: RemoteDesktopBinaryConstants.pluginId, channel: RemoteDesktopBinaryConstants.audioChannel),
      initWindow: 32_768, meta: ["viewerId": .string(path.viewerId), "v": 1])
    let accepted = state.withLock { state in
      guard !Task.isCancelled, !state.closed, !state.receivedServerClose, state.viewer?.path.viewerId == viewerId,
        state.viewer?.offersAudio == true, state.viewer?.closing == nil, state.viewer?.audio == nil
      else { return false }
      state.viewer?.audio = stream
      return true
    }
    guard accepted else {
      stream.cancel()
      throw CancellationError()
    }
    return stream
  }

  func stopAudio() {
    let stream = state.withLock { state in
      defer { state.viewer?.audio = nil }
      return state.viewer?.audio
    }
    stream?.cancel()
  }

  /// Closes all streams, cancels pending tasks, and tears down the owned Data Lane.
  public func close() {
    traceEnd("closed")
    let teardown = state.withLock { state -> (tasks: [Task<Void, Never>], viewer: Viewer?)? in
      guard !state.closed else { return nil }
      state.closed = true
      defer { (state.tasks, state.viewer) = ([], nil) }
      return (state.tasks, state.viewer)
    }
    guard let teardown else { return }
    for task in teardown.tasks { task.cancel() }
    teardown.viewer?.close()
    eventContinuation.finish()
  }

  // MARK: - Internal lifecycle

  private func runDial(
    remote: RemoteChannel, params: RemoteDesktopBinaryOpenParams, after last: Route?,
    keepalive: ClientDataLane.Keepalive, consent: RDNodeWay.Consent?
  ) async {
    let ctx = await remote.dataLaneContext()

    /// Ends an attempt that got through nowhere. When the session's connection went under it, that
    /// is why, and says nothing of any way to the computer.
    func fail(_ error: HostRequestError) async {
      let connection = ctx.controlConnection
      // Where nothing was tried, nothing speaks against the connection either.
      let holds = await dialStages.isEmpty ? remote.isOn(connection) : remote.answers(on: connection)
      end(holds ? .error(error) : .closed(reason: nil, transportDropped: true, routeKind: nil))
    }

    let switching = last?.isSwitch == true
    // Legacy host without `"data-lane"`: ONLY permit RPC fallback when not on a blocked community/main relay.
    if !switching, ctx.isConnected, !ctx.supportsDataLane, !ctx.isOnBlockedRdRelay {
      log("Desktop: left to the session's connection, as the host is too old for one of its own")
      return end(.fallbackRpc(routeKind: ctx.sessionRoute))
    }

    emit(.phase(.connecting, routeKind: nil))
    let stages: ClientDataLane.Stages
    do {
      stages = try ClientDataLane.Stages(
        via: remote, context: ctx, policy: .noCommunity, bypassP2pBackoff: params.bypassP2pBackoff,
        keepalive: keepalive)
    } catch {
      return await fail(HostRequestError(code: "unavailable", message: error.localizedDescription))
    }
    state.withLock {
      $0.hostAnswers = { await remote.answers(on: ctx.controlConnection) }
      $0.readsReplaces = ctx.readsReplaces
      $0.toReplace = params.replaces
      $0.stages = stages
    }
    let node = consent.map {
      RDNodeWay(
        via: remote, context: ctx, consent: $0, last: last?.node, allowFallback: !switching, keepalive: keepalive)
    }
    let ways = node == nil ? stages.ways : stages.ways.union([.node])
    let dial = RDViewerDial(
      RDViewerRace(ctx, ways: switching ? [.node] : ways, last: last?.way),
      clock: ctx.clock, onRelaysTurn: { [weak self] in self?.emit(.phase(.connecting, routeKind: nil)) }
    ) { [weak self] dial, attempt in
      if attempt.way == .node {
        return await node?.open(attempt, of: dial, onAttempt: { [weak self] in self?.began(.dialingRelay) })
          ?? .failed(broke: false, why: "not_allowed")
      }
      // Its signals go over the session's connection.
      if attempt.way == .punch, await !remote.isOn(ctx.controlConnection) {
        return .failed(broke: false, why: "session_offline")
      }
      self?.began(attempt.way.stage)
      return await stages.open(attempt)
    }
    defer { dial.close() }
    state.withLock {
      $0.opening = Opening(clock: ctx.clock, start: ctx.clock.now(), isAgain: last != nil, stages: stages, dial: dial)
    }

    do {
      while let path = try await dial.next() {
        do {
          var isPunchLate = false
          try await open(on: path, params: params) { isPunchLate = dial.settle(on: path) }
          if isPunchLate { await stages.leftPunch() }
          return
        } catch let closing as Closing {
          switch await fate(of: path, after: closing) {
          case .lost: break
          case .ended(let reason): return end(.closed(reason: reason, transportDropped: false, routeKind: nil))
          case .refused(let error): return end(.error(error))
          }
        }
        // Another way may do, or this one a moment later.
        state.withLock { $0.viewer.take() }?.close()
        if let node, path.way == .node {
          let failure = path.problem() ?? RDViewerFailure(relay: path.node.map { .nodeFailed($0.name) }, ending: .lost)
          dial.failed(path, broke: await node.isWorthAgain(after: failure), why: failure.trace)
        } else {
          stages.broke(path.way.stage)
          dial.failed(path, broke: true, why: "broke")
        }
      }
      try Task.checkCancellation()
      await fail(node.map { stages.error(after: $0.failure) } ?? stages.error)
    } catch is CancellationError {
      close()
    } catch is RDNodeWay.EndedByHost {
      end(.closed(reason: nil, transportDropped: false, routeKind: nil))
    } catch let failure as RDViewerFailure {
      await fail(stages.error(after: failure))
    } catch let error as HostRequestError {
      // Fall back to legacy RPC ONLY if an older host responded `unavailable` on an allowed path.
      if !switching, error.code == "unavailable", !ctx.isOnBlockedRdRelay {
        end(.fallbackRpc(routeKind: ctx.sessionRoute))
      } else if error.code == "forbidden" {
        end(.error(error))
      } else {
        await fail(error.markingRemoteDesktopRelayRestrictedIfNeeded())
      }
    } catch {
      await fail(HostRequestError(code: "unavailable", message: error.localizedDescription))
    }
  }

  private func began(_ stage: ClientDataLane.DialStage) {
    state.withLock { _ = $0.begun.insert(stage) }
    if stage == .punchingP2p { emit(.phase(.p2p, routeKind: nil)) }
  }

  /// Opens a viewer on `path`, or throws the `Closing` that says why it did not come to one. `onLive`
  /// runs before the picture is read, whose line in the log says what became of each way.
  private func open(
    on path: RDViewerDial.Path, ownsLane: Bool = true, params: RemoteDesktopBinaryOpenParams,
    onLive: () -> Void = {}
  ) async throws {
    let lane = path.lane
    // Defense-in-depth fail-closed check: never stream Remote Desktop over Community Pool or main relay.
    guard lane.routeKind.satisfies(.noCommunity) || (lane.routeKind == .rdRelay && ownsLane && path.node != nil) else {
      if ownsLane { lane.close() }
      throw Closing(error: ClientDataLane.officialRelayRestrictedError(p2pReason: .unsupported), hasLine: false)
    }

    let viewerRoute = RemoteDesktopRouteKind(dataLaneRoute: lane.routeKind)
    let (messages, outbound) = AsyncStream.makeStream(of: Outbound.self)
    let media = RDMediaSession(
      on: path, system: mediaSystem, clock: mediaClock, writer: outbound,
      replaceDisplay: { [weak self] in self?.refreshVideo(forDisplayOf: path.viewerId) },
      emit: { [weak self] event in
        guard let self else { return }
        let firstPicture = self.state.withLock { state -> Bool in
          guard !state.closed, !state.receivedServerClose, state.viewer?.path.viewerId == path.viewerId,
            state.viewer?.closing == nil
          else { return false }
          self.eventContinuation.yield(event)
          if state.pictureAt == nil, case .video(let packet) = event { return packet.kind != .config }
          return false
        }
        if firstPicture { self.tracePicture() }
      },
      route: { [weak self] route in
        self?.state.withLock { state in
          guard state.viewer?.path.viewerId == path.viewerId else { return }
          state.viewer?.mediaRoute = route
          self?.eventContinuation.yield(.mediaRoute(route))
        }
      })
    var params = params
    let isWanted = state.withLock { state -> Bool in
      guard !state.closed else { return false }
      state.quality = state.quality ?? params.quality
      params.quality = state.quality
      // The opening carries the latest preset. Later taps still need a control message.
      state.early.removeAll { if case .sessionSetQuality = $0 { true } else { false } }
      params.mode = state.mode ?? params.mode
      params.replaces = state.readsReplaces ? state.toReplace : nil
      if params.replaces != nil {
        params.takeOver = false
        state.replacing.insert(path.viewerId)
      }
      state.viewer = Viewer(path: path, ownsLane: ownsLane, mode: params.mode, media: media)
      if !state.mediaVisible { media?.setVisible(false) }
      state.viewerIds.append(path.viewerId)
      state.route = Route(way: path.way, node: path.node)
      state.routeKind = viewerRoute
      state.toReplace = state.toReplace ?? path.viewerId
      return true
    }
    guard isWanted else {
      if ownsLane { lane.close() }
      throw CancellationError()
    }

    do {
      var controlMeta = Self.buildControlMeta(viewerId: path.viewerId, params: params)
      if media != nil { controlMeta["media"] = true }
      // 1. Open `rd/control` FIRST (`initWindow: 262_144`).
      let control = try await lane.openStream(
        target: .plugin(
          pluginId: RemoteDesktopBinaryConstants.pluginId, channel: RemoteDesktopBinaryConstants.controlChannel),
        initWindow: RemoteDesktopBinaryConstants.controlInitWindow,
        meta: controlMeta)
      try use(control, by: outbound)
      // Start control reader & writer before opening `rd/video` so `session.ready` is processed immediately.
      registerTask(Task { [weak self] in await self?.readControlLoop(control, of: path, media: media) })
      registerTask(Task { [weak self] in await self?.write(messages, to: control, media: media) })

      // 2. Open `rd/video` SECOND on the exact same Data Lane (`initWindow: 1_048_576`).
      let video = try await openVideo(on: path, media: media)
      onLive()
      emit(.phase(.live, routeKind: viewerRoute))
      readVideo(video, media: media)
    } catch let closing as Closing {
      throw closing
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      // The computer may have closed the first stream meanwhile, and said why.
      throw state.withLock { $0.viewer?.closing }
        ?? Closing(
          error: error as? HostRequestError
            ?? HostRequestError(code: "unavailable", message: error.localizedDescription), hasLine: !lane.isClosed)
    }
  }

  private func use(
    _ control: MuxStream, by outbound: AsyncStream<Outbound>.Continuation
  ) throws {
    let isWanted = state.withLock { state -> Bool in
      guard !state.closed, state.viewer != nil else { return false }
      state.viewer?.control = control
      state.viewer?.outbound = outbound
      if let mode = state.mode, mode != state.viewer?.mode {
        state.viewer?.send(Outbound(message: .sessionSetMode(mode)))
      }
      for message in state.early { state.viewer?.send(Outbound(message: message)) }
      return true
    }
    if !isWanted {
      control.cancel()
      throw CancellationError()
    }
  }

  /// The control stream, held keys and input numbering outlive any number of video ports.
  public func refreshVideoLimit() { refreshVideo(forDisplayOf: nil) }

  private func binding(_ state: State) -> VideoBinding {
    let cost = networkCost()
    let limited =
      state.viewer?.media != nil && (state.quality ?? .auto) == .auto && (cost.isExpensive || cost.isConstrained)
    return VideoBinding(limited: limited, displayGeneration: state.viewer?.displayGeneration ?? 0)
  }

  private func refreshVideo(forDisplayOf viewerId: String?) {
    state.withLock { state in
      guard !state.closed, !state.receivedServerClose, let viewer = state.viewer,
        let media = viewer.media, viewer.closing == nil
      else { return }
      if let viewerId {
        guard viewer.path.viewerId == viewerId else { return }
        state.viewer?.displayGeneration += 1
      }
      // A pending open checks again before publishing its stream.
      guard viewer.isLive, viewer.replacingVideo == nil else { return }
      let next = binding(state)
      let path = viewer.path
      if path.node != nil {
        // A dedicated socket allows exactly one video port. Cancelling it releases control too.
        media.allowTrack(viewer.videoBinding?.limited == next.limited)
        return
      }
      guard next != viewer.videoBinding else { return }
      media.allowTrack(false)
      state.viewer?.replacingVideo = Task { [weak self] in
        guard let self else { return }
        do {
          let video = try await self.openVideo(on: path, media: media)
          self.readVideo(video, media: media)
        } catch {
          // A rejected optional change must never end control or unlock a stale display.
          self.state.withLock { state in
            guard !state.closed, state.viewer?.path.viewerId == path.viewerId else { return }
            state.viewer?.replacingVideo = nil
            if let old = state.viewer?.video, !old.isClosed, !old.isRemoteEnded {
              media.bindVideo(old.id, allowTrack: state.viewer?.videoBinding == self.binding(state))
              state.viewer?.send(Outbound(message: .videoRequestKeyframe))
            }
          }
        }
      }
    }
  }

  private func openVideo(on path: RDViewerDial.Path, media: RDMediaSession?) async throws -> MuxStream {
    while !Task.isCancelled {
      let requested = try state.withLock { state -> VideoBinding in
        guard !state.closed, state.viewer?.path.viewerId == path.viewerId else { throw CancellationError() }
        if let closing = state.viewer?.closing { throw closing }
        return binding(state)
      }
      var meta: JSONObject = ["viewerId": .string(path.viewerId)]
      if media != nil { meta["media"] = true }
      if requested.limited { meta["maxBitrateBps"] = 4_000_000 }
      let video = try await path.lane.openStream(
        target: .plugin(
          pluginId: RemoteDesktopBinaryConstants.pluginId, channel: RemoteDesktopBinaryConstants.videoChannel),
        initWindow: RemoteDesktopBinaryConstants.videoInitWindow, meta: meta)
      var old: MuxStream?
      do {
        let accepted = try state.withLock { state -> Bool in
          guard !Task.isCancelled, !state.closed, state.viewer?.path.viewerId == path.viewerId else {
            throw CancellationError()
          }
          if let closing = state.viewer?.closing { throw closing }
          let latest = binding(state)
          guard requested == latest || path.node != nil else { return false }
          old = state.viewer?.video
          state.viewer?.readingVideo?.cancel()
          state.viewer?.video = video
          state.viewer?.videoBinding = requested
          state.viewer?.replacingVideo = nil
          state.viewer?.isLive = true
          state.toReplace = path.viewerId
          state.early = []
          media?.bindVideo(video.id, allowTrack: requested.limited == latest.limited)
          return true
        }
        if accepted {
          old?.cancel()
          return video
        }
        video.cancel()
      } catch {
        video.cancel()
        throw error
      }
    }
    throw CancellationError()
  }

  private func readVideo(_ stream: MuxStream, media: RDMediaSession?) {
    state.withLock { state in
      guard !state.closed, state.viewer?.video === stream else { return }
      state.viewer?.readingVideo = Task { [weak self] in
        await self?.readVideoLoop(stream, media: media)
      }
    }
  }

  /// What becomes of the viewer on `path`, whose streams went with `closing`.
  private func fate(of path: RDViewerDial.Path, after closing: Closing, isLive: Bool = false) async -> Fate {
    let (stages, hostAnswers, readsReplaces, video) = state.withLock {
      ($0.stages, $0.hostAnswers, $0.readsReplaces, $0.viewer?.video)
    }
    // The computer closes both streams for the same reason, and the line may go in between.
    if let reason = RemoteDesktopCloseReason(closing: closing.error)
      ?? RemoteDesktopCloseReason(closing: video?.closeError)
    {
      return .ended(reason)
    }
    let error = closing.error?.markingRemoteDesktopRelayRestrictedIfNeeded()
    if let error, error.isOfficialRelayRestricted { return .refused(error) }
    let problem = path.problem()
    if let problem, let stages, !problem.isBroken {
      // The node turned it away, which leaves one that is not open yet its other ways.
      guard isLive else { return .lost }
      return problem.ending == .withdrawn ? .ended(nil) : .refused(stages.error(after: problem))
    }
    // The computer may say with its last word that it wants this device no more.
    if path.lane.closingReason.map({ $0 == .remoteOff || !$0.reconnects }) ?? (error?.code == "forbidden") {
      return isLive ? .ended(nil) : .refused(error ?? HostRequestError(code: "forbidden", message: ""))
    }
    if let error, !closing.wasOpen, closing.hasLine, error.code != "timeout" { return .refused(error) }
    // That word does not always get through. One that left the node, or closed the picture and not
    // the connection, ended it if it still answers. The next viewer finds out where the computer
    // reads whose place that takes.
    guard !readsReplaces, problem?.ending == .left || (closing.wasOpen && closing.hasLine) else { return .lost }
    if isLive { emit(.asking) }
    return await hostAnswers?() ?? false ? .ended(nil) : .lost
  }

  private func readControlLoop(_ stream: MuxStream, of path: RDViewerDial.Path, media: RDMediaSession?) async {
    var decoder = RemoteDesktopControlDecoder()
    var cursorImages = false
    for await event in stream.events {
      if isClosed { return }
      switch event {
      case .data(let chunk):
        stream.consume(chunk.count)
        guard let messages = try? decoder.push(chunk) else { continue }
        for json in messages {
          if !cursorImages && json["type"] == "cursor.image" { continue }
          guard let msg = RemoteDesktopHostToViewerControl(json: json) else { continue }
          if case .sessionReady(let id, let mode, _, _, _, _, _, _, _, _, let shares, let capabilities) = msg {
            cursorImages = id == path.viewerId && capabilities.names.contains("cursor.image")
            state.withLock { state in
              guard state.viewer?.path.viewerId == path.viewerId else { return }
              state.viewer?.images = id == path.viewerId && shares && capabilities.names.contains("clipboard.image")
              if id != path.viewerId || mode != .control { state.viewer?.shortcutRevision &+= 1 }
              state.viewer?.controls = id == path.viewerId && mode == .control
              state.viewer?.offersAudio =
                id == path.viewerId && capabilities.names.contains(RemoteDesktopCapabilities.audioListen)
              state.viewer?.offersMute =
                id == path.viewerId && capabilities.names.contains(RemoteDesktopCapabilities.audioMute)
              state.viewer?.offersLiteral = id == path.viewerId && capabilities.supportsLiteralInput
            }
          }
          if case .modeChanged(let id, let mode, _) = msg, id == path.viewerId {
            state.withLock {
              guard $0.viewer?.path.viewerId == id else { return }
              if mode != .control { $0.viewer?.shortcutRevision &+= 1 }
              $0.viewer?.controls = mode == .control
            }
          }
          if case .notice(let code, _, _, _) = msg {
            state.withLock {
              guard $0.viewer?.path.viewerId == path.viewerId else { return }
              if code == .screenLocked || code == .permissionLost || code == .displayAsleep || code == .noActiveDisplay
              {
                $0.viewer?.shortcutRevision &+= 1
              }
              switch code {
              case .screenLocked: $0.viewer?.locked = true
              case .screenUnlocked: $0.viewer?.locked = false
              case .permissionLost: $0.viewer?.permissionLost = true
              default: break
              }
            }
          }
          if case .sessionClosed(_, let reason, _) = msg {
            media?.stop()
            state.withLock { $0.viewer?.clip }?.cancel()
            state.withLock { $0.receivedServerClose = true }
            traceEnd("\(reason)")
          } else if let media {
            media.control(msg, json: json)
            continue
          }
          emit(.control(msg))
        }
      case .end:
        media?.stop()
        state.withLock { $0.viewer?.control === stream ? $0.viewer?.clip : nil }?.cancel()
        continue
      case .closed(let error):
        await closed(path, with: Closing(error: error, wasOpen: true, hasLine: !path.lane.isClosed))
        return
      }
    }
  }

  private func closed(_ path: RDViewerDial.Path, with closing: Closing) async {
    let (isOver, viewer) = state.withLock { state -> (Bool, Viewer?) in
      guard state.viewer?.path.viewerId == path.viewerId else { return (false, nil) }
      state.viewer?.closing = closing
      return (state.receivedServerClose, state.viewer)
    }
    guard let viewer else { return }
    viewer.media?.stop()
    viewer.clip?.cancel()
    if isOver { return close() }
    guard viewer.isLive else {
      // Where it is being opened sees to it, and need not wait for the other stream.
      if viewer.ownsLane { path.lane.close() }
      return
    }
    let route = RemoteDesktopRouteKind(dataLaneRoute: path.lane.routeKind)
    switch await fate(of: path, after: closing, isLive: true) {
    case .lost: end(.closed(reason: nil, transportDropped: true, routeKind: route))
    case .ended(let reason): end(.closed(reason: reason, transportDropped: false, routeKind: route))
    case .refused(let error): end(.error(error))
    }
  }

  private func write(_ messages: AsyncStream<Outbound>, to stream: MuxStream, media: RDMediaSession?) async {
    var held = Set<String>()
    for await item in messages {
      if isClosed || stream.isClosed { return }
      let json = item.message.json
      let message = media?.prepare(json) ?? json
      guard let encoded = try? RemoteDesktopBinaryCodec.encodeControlMessage(message) else { continue }
      do {
        if let revision = item.shortcutRevision, case .input(.key(let code, let action, _, _)) = item.message {
          let written: Bool
          if action == .down {
            written = try await stream.write(
              encoded,
              ifReady: {
                guard self.canSendShortcuts else { return false }
                return self.state.withLock {
                  $0.viewer?.control === stream && $0.viewer?.shortcutRevision == revision
                }
              }, onSent: { media?.sent(message) })
            if written { held.insert(code) }
          } else if held.remove(code) != nil {
            written = try await stream.write(encoded, ifReady: { true }, onSent: { media?.sent(message) })
          } else {
            written = false
          }
          if let focus = item.focus {
            state.withLock {
              guard $0.viewer?.control === stream else { return }
              $0.viewer?.sentFocus = focus
              if written { $0.viewer?.writtenFocus = focus }
            }
          }
          item.sent?(written)
          continue
        }
        if let window = item.pasteWindow {
          _ = try await stream.write(
            encoded,
            ifReady: {
              self.state.withLock {
                guard let viewer = $0.viewer else { return false }
                return !($0.closed || $0.receivedServerClose) && viewer.control === stream && viewer.controls
                  && viewer.images && !viewer.locked && viewer.pasteWindow == window
              }
            }
          ) {
            media?.sent(message)
            if let change = item.finishesText {
              self.state.withLock {
                if $0.viewer?.control === stream, $0.viewer?.pendingText == change, $0.viewer?.pasteWindow == window {
                  $0.viewer?.pendingText = nil
                }
              }
            }
          }
          continue
        }
        let written = try await stream.write(
          encoded,
          ifReady: {
            guard let generation = item.inputGeneration else { return true }
            return self.state.withLock {
              guard let viewer = $0.viewer, viewer.control === stream, viewer.inputGeneration == generation else {
                return false
              }
              return item.press?.begin() ?? true
            }
          }, onSent: { media?.sent(message) })
        if let focus = item.focus {
          state.withLock {
            guard $0.viewer?.control === stream else { return }
            $0.viewer?.sentFocus = focus
            if written { $0.viewer?.writtenFocus = focus }
          }
        }
        item.sent?(written)
      } catch {
        item.sent?(false)
        return
      }
    }
  }

  private func readVideoLoop(_ stream: MuxStream, media: RDMediaSession?) async {
    var decoder = RemoteDesktopVideoStreamDecoder()
    var hasPicture = false
    for await event in stream.events {
      guard state.withLock({ !$0.closed && $0.viewer?.video === stream }) else { return }
      switch event {
      case .data(let chunk):
        stream.consume(chunk.count)
        guard let packets = try? decoder.push(chunk) else {
          guard state.withLock({ $0.viewer?.video === stream && $0.viewer?.replacingVideo == nil }) else { return }
          return end(.error(HostRequestError(code: "internal", message: "Malformed rd/video binary packet")))
        }
        for packet in packets {
          if media == nil, !hasPicture, packet.kind != .config {
            hasPicture = true
            tracePicture()
          }
          if let media { media.video(packet, from: stream.id) } else { emit(.video(packet)) }
        }
      case .end, .closed:
        let clip = state.withLock { state -> MuxStream? in
          guard !state.closed, state.viewer?.video === stream, state.viewer?.replacingVideo == nil else { return nil }
          media?.stop()
          if !state.receivedServerClose { eventContinuation.yield(.videoEnded) }
          return state.viewer?.clip
        }
        clip?.cancel()
        return
      }
    }
  }

  private func emit(_ event: RemoteDesktopBinaryInbound) {
    guard !isClosed else { return }
    eventContinuation.yield(event)
  }

  /// Says how it ended, and closes. What the computer's owner ended before is told like a picture
  /// they end now.
  private func end(_ event: RemoteDesktopBinaryInbound) {
    traceEnd(event.trace)
    if case .error(let error) = event, error.isEndedByOwner {
      emit(.closed(reason: .hostDisconnected, transportDropped: false, routeKind: nil))
    } else {
      emit(event)
    }
    close()
  }

  /// Tells the log that there is a picture now.
  private func tracePicture() {
    let opening = state.withLock { state -> Opening? in
      state.pictureAt = state.opening?.clock.now()
      return state.opening
    }
    guard let opening, let routeKind else { return }
    let picture: TraceLine = opening.isAgain ? "picture back" : "picture"
    log("Desktop: \(picture) after \(ms: opening.passed) ms over \(routeKind); \(opening.ways)")
  }

  /// Tells the log how the session ended, the first time there is something to tell of that.
  private func traceEnd(_ how: TraceLine) {
    let (opening, pictureAt, routeKind) = state.withLock { ($0.opening.take(), $0.pictureAt, $0.routeKind) }
    guard let opening else { return }
    if let pictureAt, let routeKind {
      log("Desktop: picture gone after \(ms: opening.clock.now() - pictureAt) ms over \(routeKind) (\(how))")
    } else {
      log("Desktop: no picture after \(ms: opening.passed) ms (\(how)); \(opening.ways)")
    }
  }

  private func registerTask(_ task: Task<Void, Never>) {
    let shouldCancel = state.withLock { state -> Bool in
      if state.closed { return true }
      state.tasks.append(task)
      return false
    }
    if shouldCancel { task.cancel() }
  }

  public static func buildControlMeta(viewerId: String, params: RemoteDesktopBinaryOpenParams) -> JSONObject {
    var meta: JSONObject = [
      "viewerId": .string(viewerId),
      "mode": .string(params.mode.rawValue),
      "mapPrimaryModifier": .bool(params.mapPrimaryModifier),
      "cursorImages": true,
    ]
    if params.takeOver { meta["takeOver"] = .bool(true) }
    if let replaces = params.replaces { meta["replaces"] = .string(replaces) }
    if let quality = params.quality { meta["quality"] = .string(quality.rawValue) }
    if let codec = params.codec { meta["codec"] = .string(codec.rawValue) }
    if let displayIndex = params.displayIndex { meta["displayIndex"] = .int(displayIndex) }
    if let localCursor = params.localCursor {
      meta["localCursor"] = .bool(localCursor)
    }
    if params.clipboard { meta["clipboard"] = .bool(true) }
    return meta
  }

  /// Generates a 16-hex viewer identifier (`rd_<16 hex>`) matching the host's viewer ID format.
  public static func generateViewerId() -> String {
    var bytes = [UInt8](repeating: 0, count: 8)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    return "rd_" + bytes.map { String(format: "%02x", $0) }.joined()
  }
}

extension HostRequestError {
  /// Whether the computer turned a desktop away as somebody there had ended the one it was to take
  /// the place of.
  public var isEndedByOwner: Bool { code == "forbidden" && reason == "rd_owner_disconnected" }

  private enum TracedCode: String, CaseIterable {
    case busy, forbidden, `internal`, restricted, timeout, unavailable, unsupported
    case hostOffline = "host_offline"
  }

  /// For the log, which gets none of the computer's own words.
  fileprivate var trace: TraceLine {
    if isEndedByOwner { return "rd_owner_disconnected" }
    if let relay = dataLaneFailure?.relay, relay != .unavailable, relay != .failed { return relay.trace }
    if let p2pReason, p2pReason != .unsupported { return "\(p2pReason)" }
    return TracedCode(rawValue: code).map { "\($0)" } ?? "other"
  }
}

extension RemoteDesktopBinaryInbound {
  /// How a session ends with it, for the log.
  fileprivate var trace: TraceLine {
    switch self {
    case .closed(let reason?, _, _): "\(reason)"
    case .closed(nil, transportDropped: true, nil): "session_offline"
    case .closed(nil, transportDropped: true, _): "broke"
    case .closed: "ended_there"
    case .error(let error): error.trace
    case .fallbackRpc: "left to the session's connection"
    case .phase, .control, .video, .mediaVideo, .mediaOverflow, .mediaRoute, .videoEnded, .asking: "closed"
    }
  }
}

extension RemoteDesktopViewerToHostControl {
  fileprivate var changesClipboardFocus: Bool {
    switch self {
    case .inputReleaseAll, .input(.text): true
    case .input(.key(_, let edge, _, _)): edge != .up
    case .input(.mouseButton(_, let edge, _, _, _, _)): edge != .up
    default: false
    }
  }

  /// Whether it holds for whichever viewer shows the desktop, and not just for the picture of one.
  var isSetting: Bool {
    switch self {
    case .videoPause, .sessionSetQuality, .sessionSelectDisplay, .sessionSetMode, .sessionSetLocalCursor: true
    case .input, .videoAck, .videoRequestKeyframe, .sessionTakeOver, .sessionSetPrivacy, .audioMute, .sessionPing,
      .clipboard, .clipboardTarget, .inputReleaseAll:
      false
    }
  }
}

extension RemoteChannel.DataLaneContext {
  /// The route of a picture that goes over the session's own connection.
  fileprivate var sessionRoute: RemoteDesktopRouteKind {
    switch currentReach {
    case .direct(let address): address.isPrivateLAN ? .lanDirect : .direct
    case .relay(_, _, _, let isOwn): isOwn ? .ownRelay : .officialRelay
    default: .direct
    }
  }
}
