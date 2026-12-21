import Foundation
import zlib

/// Binary WebSocket framing, JSON payloads, audio fixtures, and error classification for
/// Volcengine Doubao Speech BigModel Streaming ASR (SAUC v3).
/// See `docs/volcengine-asr.md` for the shared specification.
public enum VolcengineAsrProtocol {
  /// Default optimized bidirectional streaming endpoint supporting two-pass refinement (`enable_nonstream`).
  public static let defaultEndpointURL = URL(string: "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async")!

  /// Required audio stream format: 16 kHz, 16-bit signed little-endian PCM, mono.
  public static let sampleRate = 16_000
  public static let bitsPerSample = 16
  public static let channels = 1
  /// Recommended packet duration for optimal bidirectional streaming latency (200 ms = 6400 bytes).
  public static let chunkDurationMs = 200
  public static let chunkByteSize = (sampleRate * (bitsPerSample / 8) * channels * chunkDurationMs) / 1000

  public static let protocolVersion: UInt8 = 0b0001
  public static let headerSizeWords: UInt8 = 0b0001

  public enum MessageType: UInt8, Equatable, Sendable {
    case fullClientRequest = 0b0001
    case audioOnlyRequest = 0b0010
    case serverFullResponse = 0b1001
    case serverErrorResponse = 0b1111
  }

  public enum MessageFlags: UInt8, Equatable, Sendable {
    case noSequence = 0b0000
    case positiveSequence = 0b0001
    case negativeNoSequence = 0b0010
    case negativeWithSequence = 0b0011
  }

  public enum Serialization: UInt8, Equatable, Sendable {
    case none = 0b0000
    case json = 0b0001
  }

  public enum Compression: UInt8, Equatable, Sendable {
    case none = 0b0000
    case gzip = 0b0001
  }

  /// Builds the WebSocket HTTP upgrade headers for the selected authentication mode.
  public static func authHeaders(
    credentials: VolcengineCredentials,
    requestId: String = UUID().uuidString.lowercased(),
    connectId: String = UUID().uuidString.lowercased()
  ) -> [String: String] {
    var headers: [String: String] = [
      "X-Api-Resource-Id": credentials.effectiveResourceId,
      "X-Api-Request-Id": requestId,
      "X-Api-Sequence": "-1",
      "X-Api-Connect-Id": connectId,
    ]
    switch credentials.authMode {
    case .apiKey:
      headers["X-Api-Key"] = credentials.apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    case .appAndToken:
      headers["X-Api-App-Key"] = credentials.appId.trimmingCharacters(in: .whitespacesAndNewlines)
      headers["X-Api-Access-Key"] = credentials.accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return headers
  }

  /// Builds the initial JSON payload for the Full Client Request.
  /// `audio.language` is intentionally omitted on `bigmodel_async` so mixed Chinese/English
  /// recognition and two-pass refinement stay active.
  public static func fullClientRequestJSON(
    polish: VolcenginePolishOptions = .default,
    uid: String = "yuyu-ios",
    platform: String = "iOS"
  ) throws -> Data {
    let payload: [String: Any] = [
      "user": [
        "uid": uid,
        "platform": platform,
      ],
      "audio": [
        "format": "pcm",
        "codec": "raw",
        "rate": sampleRate,
        "bits": bitsPerSample,
        "channel": channels,
      ],
      "request": [
        "model_name": "bigmodel",
        "enable_itn": polish.enableItn,
        "enable_punc": polish.enablePunctuation,
        "enable_ddc": polish.enableDisfluencyCorrection,
        "enable_nonstream": polish.enableTwoPass,
        "show_utterances": true,
        "result_type": "full",
      ],
    ]
    return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  }

  /// Encodes the initial Full Client Request binary frame (default `seq = 1`, JSON + Gzip).
  public static func encodeFullClientRequest(
    seq: Int32 = 1,
    polish: VolcenginePolishOptions = .default,
    uid: String = "yuyu-ios",
    platform: String = "iOS",
    compression: Compression = .gzip
  ) throws -> Data {
    let json = try fullClientRequestJSON(polish: polish, uid: uid, platform: platform)
    return try encodeFullClientRequest(seq: seq, jsonPayload: json, compression: compression)
  }

  /// Encodes a Full Client Request frame from a raw JSON payload.
  public static func encodeFullClientRequest(
    seq: Int32 = 1,
    jsonPayload: Data,
    compression: Compression = .gzip
  ) throws -> Data {
    let body = try compress(jsonPayload, using: compression)
    var frame = Data(capacity: 12 + body.count)
    frame.append(
      headerBytes(type: .fullClientRequest, flags: .positiveSequence, serialization: .json, compression: compression))
    frame.appendBigEndian(Int32(abs(seq)))
    frame.appendBigEndian(UInt32(body.count))
    frame.append(body)
    return frame
  }

  /// Encodes an Audio-Only Client Request frame.
  /// When `isLast` is true, sets `negativeWithSequence` (`0b0011`) and negates `seq` (`-abs(seq)`).
  public static func encodeAudioChunk(
    seq: Int32,
    pcmData: Data,
    isLast: Bool,
    compression: Compression = .gzip
  ) throws -> Data {
    let flags: MessageFlags = isLast ? .negativeWithSequence : .positiveSequence
    let signedSeq: Int32 = isLast ? -abs(seq) : abs(seq)
    let body = try compress(pcmData, using: compression)
    var frame = Data(capacity: 12 + body.count)
    frame.append(headerBytes(type: .audioOnlyRequest, flags: flags, serialization: .none, compression: compression))
    frame.appendBigEndian(signedSeq)
    frame.appendBigEndian(UInt32(body.count))
    frame.append(body)
    return frame
  }

  /// Splits raw PCM bytes into fixed-size chunks (default 200 ms = 6400 bytes).
  public static func splitPcmIntoChunks(_ pcm: Data, chunkSize: Int = chunkByteSize) -> [Data] {
    guard chunkSize > 0, !pcm.isEmpty else { return [] }
    var out: [Data] = []
    var offset = 0
    while offset < pcm.count {
      let end = min(offset + chunkSize, pcm.count)
      out.append(pcm.subdata(in: offset..<end))
      offset = end
    }
    return out
  }

  /// Encodes a server full response frame (primarily for unit tests and fake servers).
  public static func encodeServerResponseForTesting(
    seq: Int32,
    jsonPayload: Data,
    isLast: Bool,
    compression: Compression = .gzip
  ) throws -> Data {
    let flags: MessageFlags = isLast ? .negativeWithSequence : .positiveSequence
    let body = try compress(jsonPayload, using: compression)
    var frame = Data(capacity: 12 + body.count)
    frame.append(headerBytes(type: .serverFullResponse, flags: flags, serialization: .json, compression: compression))
    frame.appendBigEndian(seq)
    frame.appendBigEndian(UInt32(body.count))
    frame.append(body)
    return frame
  }

  /// Encodes a server error frame (primarily for unit tests and fake servers).
  public static func encodeServerErrorForTesting(
    code: Int32,
    message: String,
    compression: Compression = .none
  ) throws -> Data {
    let raw = Data(message.utf8)
    let body = try compress(raw, using: compression)
    var frame = Data(capacity: 12 + body.count)
    frame.append(
      headerBytes(type: .serverErrorResponse, flags: .noSequence, serialization: .json, compression: compression))
    frame.appendBigEndian(code)
    frame.appendBigEndian(UInt32(body.count))
    frame.append(body)
    return frame
  }

  /// Decodes a binary frame sent by the Volcengine SAUC server.
  public static func decodeServerFrame(_ rawData: Data) throws -> VolcengineServerFrame {
    let data = rawData.startIndex == 0 ? rawData : Data(rawData)
    guard data.count >= 4 else {
      throw VolcengineAsrError(kind: .server, message: "Truncated Volcengine frame header")
    }
    guard data[0] >> 4 == protocolVersion else {
      throw VolcengineAsrError(kind: .server, message: "Unsupported protocol version")
    }
    let headerWords = Int(data[0] & 0x0F)
    let headerBytesCount = headerWords * 4
    guard headerWords >= 1, data.count >= headerBytesCount else {
      throw VolcengineAsrError(kind: .server, message: "Invalid Volcengine frame header size")
    }

    let rawType = data[1] >> 4
    let rawFlags = data[1] & 0x0F
    let rawSerialization = data[2] >> 4
    let rawCompression = data[2] & 0x0F

    var cursor = headerBytesCount
    var sequence: Int32 = 0
    var event: Int32 = 0
    let isLastPackage = (rawFlags & 0x02) != 0

    if (rawFlags & 0x01) != 0 {
      guard cursor + 4 <= data.count else {
        throw VolcengineAsrError(kind: .server, message: "Truncated sequence field")
      }
      sequence = data.readBigEndianInt32(at: cursor)
      cursor += 4
    }

    if (rawFlags & 0x04) != 0 {
      guard cursor + 4 <= data.count else {
        throw VolcengineAsrError(kind: .server, message: "Truncated event field")
      }
      event = data.readBigEndianInt32(at: cursor)
      cursor += 4
    }

    guard let msgType = MessageType(rawValue: rawType) else {
      throw VolcengineAsrError(kind: .server, message: "Unknown Volcengine message type \(rawType)")
    }

    switch msgType {
    case .serverFullResponse:
      guard cursor + 4 <= data.count else {
        throw VolcengineAsrError(kind: .server, message: "Truncated payload size")
      }
      let payloadSize = Int(data.readBigEndianUInt32(at: cursor))
      cursor += 4
      guard payloadSize >= 0, cursor + payloadSize <= data.count else {
        throw VolcengineAsrError(kind: .server, message: "Truncated server response payload")
      }
      let slice = data.subdata(in: cursor..<(cursor + payloadSize))
      let plain = try decompress(slice, rawCompression: rawCompression)
      let payload = try decodeResponsePayload(plain, rawSerialization: rawSerialization)
      if let code = payload.status, code != 0 && code != 20000000 {
        return .error(code: code, message: payload.error ?? extractErrorMessage(from: plain))
      }
      return .fullResponse(
        VolcengineServerResponse(
          sequence: sequence,
          event: event,
          isLastPackage: isLastPackage,
          text: payload.text,
          utterances: payload.utterances,
          audioDurationMs: payload.audioDurationMs,
          errorMessage: payload.error
        )
      )

    case .serverErrorResponse:
      guard cursor + 8 <= data.count else {
        throw VolcengineAsrError(kind: .server, message: "Truncated server error frame")
      }
      let errorCode = Int(data.readBigEndianInt32(at: cursor))
      cursor += 4
      let payloadSize = Int(data.readBigEndianUInt32(at: cursor))
      cursor += 4
      let availableEnd = min(data.count, cursor + payloadSize)
      let slice = data.subdata(in: cursor..<availableEnd)
      let plain = (try? decompress(slice, rawCompression: rawCompression)) ?? slice
      let message = extractErrorMessage(from: plain)
      return .error(code: errorCode, message: message)

    case .fullClientRequest, .audioOnlyRequest:
      throw VolcengineAsrError(kind: .server, message: "Unexpected client frame type from server")
    }
  }

  /// Classifies HTTP upgrade errors, server binary error codes, and transport errors into
  /// user-actionable buckets: credentials, quota, network, invalidRequest, or server.
  public static func classifyError(
    httpStatus: Int? = nil,
    serverCode: Int? = nil,
    message: String? = nil,
    isNetworkFailure: Bool = false
  ) -> VolcengineErrorKind {
    let lowered = (message ?? "").lowercased()

    if let httpStatus {
      if httpStatus == 401 || httpStatus == 403 {
        return .credentials
      }
      if httpStatus == 402 || httpStatus == 429 {
        return .quota
      }
    }

    if let serverCode {
      switch serverCode {
      case 45000081:
        return .network
      case 45000001, 45000002, 45000151:
        return .invalidRequest
      default:
        break
      }
    }

    let quotaKeywords = [
      "quota", "balance", "arrears", "overdue", "exhausted", "insufficient",
      "concurrent", "concurrency", "rate limit", "too many requests", "qps",
      "额度", "余额", "欠费", "超限", "并发", "配额",
    ]
    if quotaKeywords.contains(where: { lowered.contains($0) }) {
      return .quota
    }
    if serverCode == 55000031 {
      return .server
    }

    let authKeywords = [
      "unauthorized", "forbidden", "invalid key", "api key", "api-key",
      "access key", "access token", "app key", "appid", "app id",
      "auth", "signature", "permission", "resource not granted", "resource id",
      "鉴权", "认证", "密钥", "无权限", "无效的token", "无效token",
    ]
    if authKeywords.contains(where: { lowered.contains($0) }) {
      return .credentials
    }

    if let httpStatus, (500...599).contains(httpStatus) {
      return .server
    }
    if let serverCode, (55000000...55099999).contains(serverCode) {
      return .server
    }
    return isNetworkFailure ? .network : .server
  }

  private static func headerBytes(
    type: MessageType,
    flags: MessageFlags,
    serialization: Serialization,
    compression: Compression
  ) -> Data {
    Data([
      (protocolVersion << 4) | headerSizeWords,
      (type.rawValue << 4) | flags.rawValue,
      (serialization.rawValue << 4) | compression.rawValue,
      0x00,
    ])
  }

  private static func compress(_ data: Data, using compression: Compression) throws -> Data {
    switch compression {
    case .none:
      return data
    case .gzip:
      return try VolcengineGzip.compress(data)
    }
  }

  private static func decompress(_ data: Data, rawCompression: UInt8) throws -> Data {
    guard !data.isEmpty else { return Data() }
    switch rawCompression {
    case Compression.none.rawValue:
      return data
    case Compression.gzip.rawValue:
      return try VolcengineGzip.decompress(data)
    default:
      throw VolcengineAsrError(kind: .server, message: "Unsupported compression \(rawCompression)")
    }
  }

  private struct DecodedPayload {
    var text: String
    var utterances: [VolcengineUtterance]
    var audioDurationMs: Int?
    var error: String?
    var status: Int?
  }

  private static func decodeResponsePayload(_ data: Data, rawSerialization: UInt8) throws -> DecodedPayload {
    guard !data.isEmpty, rawSerialization == Serialization.json.rawValue,
      let root = try JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      throw VolcengineAsrError(kind: .server, message: "Invalid Volcengine response")
    }
    let statusValue = root["code"] ?? root["status_code"]
    let status = statusValue as? Int ?? (statusValue as? String).flatMap(Int.init)
    let error = root["error"] as? String
    let audioInfo = root["audio_info"] as? [String: Any]
    let duration = audioInfo?["duration"] as? Int
    let result = root["result"] as? [String: Any] ?? (root["result"] as? [[String: Any]])?.first
    let text = result?["text"] as? String ?? ""
    var utterances: [VolcengineUtterance] = []
    if let rawUtterances = result?["utterances"] as? [[String: Any]] {
      utterances = rawUtterances.map { item in
        VolcengineUtterance(
          text: item["text"] as? String ?? "",
          definite: item["definite"] as? Bool ?? false,
          startTimeMs: item["start_time"] as? Int ?? 0,
          endTimeMs: item["end_time"] as? Int ?? 0
        )
      }
    }
    return DecodedPayload(text: text, utterances: utterances, audioDurationMs: duration, error: error, status: status)
  }

  private static func extractErrorMessage(from data: Data) -> String {
    guard !data.isEmpty else { return "" }
    if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      if let err = obj["error"] as? String, !err.isEmpty { return err }
      if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
    }
    return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }
}

/// One utterance segment returned when `show_utterances` is enabled.
public struct VolcengineUtterance: Equatable, Hashable, Sendable {
  public var text: String
  public var definite: Bool
  public var startTimeMs: Int
  public var endTimeMs: Int

  public init(text: String, definite: Bool, startTimeMs: Int = 0, endTimeMs: Int = 0) {
    self.text = text
    self.definite = definite
    self.startTimeMs = startTimeMs
    self.endTimeMs = endTimeMs
  }
}

/// Parsed payload from a `SERVER_FULL_RESPONSE` frame.
public struct VolcengineServerResponse: Equatable, Hashable, Sendable {
  public var sequence: Int32
  public var event: Int32
  public var isLastPackage: Bool
  public var text: String
  public var utterances: [VolcengineUtterance]
  public var audioDurationMs: Int?
  public var errorMessage: String?

  public init(
    sequence: Int32,
    event: Int32 = 0,
    isLastPackage: Bool,
    text: String,
    utterances: [VolcengineUtterance] = [],
    audioDurationMs: Int? = nil,
    errorMessage: String? = nil
  ) {
    self.sequence = sequence
    self.event = event
    self.isLastPackage = isLastPackage
    self.text = text
    self.utterances = utterances
    self.audioDurationMs = audioDurationMs
    self.errorMessage = errorMessage
  }
}

/// Decoded Volcengine server binary frame.
public enum VolcengineServerFrame: Equatable, Sendable {
  case fullResponse(VolcengineServerResponse)
  case error(code: Int, message: String)
}

/// Actionable error category surfaced in UI so the user knows whether to fix credentials, quota, or network.
public enum VolcengineErrorKind: String, Equatable, Hashable, Sendable {
  case credentials
  case quota
  case network
  case invalidRequest
  case server
}

/// Structured error from Volcengine streaming ASR (guaranteed free of raw secrets).
public struct VolcengineAsrError: Error, Equatable, Hashable, Sendable {
  public var kind: VolcengineErrorKind
  public var httpStatus: Int?
  public var serverCode: Int?
  public var message: String
  public var logId: String?

  public init(
    kind: VolcengineErrorKind,
    httpStatus: Int? = nil,
    serverCode: Int? = nil,
    message: String,
    logId: String? = nil
  ) {
    self.kind = kind
    self.httpStatus = httpStatus
    self.serverCode = serverCode
    self.message = message
    self.logId = logId
  }
}

/// Deterministic built-in synthetic PCM test audio (16 kHz, 16-bit signed LE, mono) for credential verification.
public enum VolcengineTestAudio {
  /// Generates `durationMs` (default 600 ms = 3 x 200 ms chunks) of modulated speech-band PCM audio.
  public static func generateSamplePcm(durationMs: Int = 600) -> Data {
    let sampleCount = max(1, (VolcengineAsrProtocol.sampleRate * durationMs) / 1000)
    var data = Data(capacity: sampleCount * 2)
    let sampleRate = Double(VolcengineAsrProtocol.sampleRate)
    for i in 0..<sampleCount {
      let t = Double(i) / sampleRate
      // Smooth envelope over a 220 Hz + 440 Hz tone so it is valid non-zero audio without clipping.
      let envelope = sin(Double.pi * Double(i) / Double(sampleCount))
      let wave = 0.6 * sin(2.0 * Double.pi * 220.0 * t) + 0.4 * sin(2.0 * Double.pi * 440.0 * t)
      let sample = Int16(max(-32767.0, min(32767.0, wave * envelope * 8000.0)))
      let le = sample.littleEndian
      withUnsafeBytes(of: le) { data.append(contentsOf: $0) }
    }
    return data
  }
}

/// Minimal RFC 1952 Gzip wrapper over system `zlib` (available on macOS and iOS with zero extra deps).
public enum VolcengineGzip {
  public static func compress(_ input: Data) throws -> Data {
    var stream = z_stream()
    let initStatus = deflateInit2_(
      &stream,
      Z_DEFAULT_COMPRESSION,
      Z_DEFLATED,
      MAX_WBITS + 16,  // +16 writes RFC 1952 gzip header and CRC32 trailer.
      8,
      Z_DEFAULT_STRATEGY,
      ZLIB_VERSION,
      Int32(MemoryLayout<z_stream>.size)
    )
    guard initStatus == Z_OK else {
      throw VolcengineAsrError(kind: .server, message: "zlib deflateInit2 failed (\(initStatus))")
    }
    defer { deflateEnd(&stream) }

    var output = Data(capacity: max(64, input.count / 2 + 32))
    let chunkSize = 16_384
    var buffer = [UInt8](repeating: 0, count: chunkSize)

    let status: Int32 = input.withUnsafeBytes { rawIn in
      stream.next_in = UnsafeMutablePointer(mutating: rawIn.bindMemory(to: Bytef.self).baseAddress)
      stream.avail_in = uInt(input.count)
      var ret: Int32 = Z_OK
      repeat {
        ret = buffer.withUnsafeMutableBytes { rawOut in
          stream.next_out = rawOut.bindMemory(to: Bytef.self).baseAddress
          stream.avail_out = uInt(chunkSize)
          let step = deflate(&stream, Z_FINISH)
          let produced = chunkSize - Int(stream.avail_out)
          if produced > 0, let base = rawOut.baseAddress {
            output.append(base.assumingMemoryBound(to: UInt8.self), count: produced)
          }
          return step
        }
      } while ret == Z_OK
      return ret
    }

    guard status == Z_STREAM_END else {
      throw VolcengineAsrError(kind: .server, message: "zlib deflate failed (\(status))")
    }
    return output
  }

  public static func decompress(_ input: Data) throws -> Data {
    guard !input.isEmpty else { return Data() }
    var stream = z_stream()
    let initStatus = inflateInit2_(
      &stream,
      MAX_WBITS + 32,  // +32 accepts gzip or zlib headers.
      ZLIB_VERSION,
      Int32(MemoryLayout<z_stream>.size)
    )
    guard initStatus == Z_OK else {
      throw VolcengineAsrError(kind: .server, message: "zlib inflateInit2 failed (\(initStatus))")
    }
    defer { inflateEnd(&stream) }

    var output = Data(capacity: input.count * 2)
    let chunkSize = 16_384
    let maxOutputBytes = 4 * 1024 * 1024
    var buffer = [UInt8](repeating: 0, count: chunkSize)

    let status: Int32 = input.withUnsafeBytes { rawIn in
      stream.next_in = UnsafeMutablePointer(mutating: rawIn.bindMemory(to: Bytef.self).baseAddress)
      stream.avail_in = uInt(input.count)
      var ret: Int32 = Z_OK
      repeat {
        ret = buffer.withUnsafeMutableBytes { rawOut in
          stream.next_out = rawOut.bindMemory(to: Bytef.self).baseAddress
          stream.avail_out = uInt(chunkSize)
          let step = inflate(&stream, Z_NO_FLUSH)
          let produced = chunkSize - Int(stream.avail_out)
          if produced > 0, let base = rawOut.baseAddress {
            output.append(base.assumingMemoryBound(to: UInt8.self), count: produced)
          }
          return step
        }
        if output.count > maxOutputBytes {
          return Z_MEM_ERROR
        }
      } while ret == Z_OK
      return ret
    }

    guard status == Z_STREAM_END else {
      throw VolcengineAsrError(kind: .server, message: "zlib inflate failed (\(status))")
    }
    return output
  }
}

extension Data {
  mutating func appendBigEndian(_ value: Int32) {
    var be = value.bigEndian
    Swift.withUnsafeBytes(of: &be) { append(contentsOf: $0) }
  }

  mutating func appendBigEndian(_ value: UInt32) {
    var be = value.bigEndian
    Swift.withUnsafeBytes(of: &be) { append(contentsOf: $0) }
  }

  func readBigEndianInt32(at offset: Int) -> Int32 {
    let base = startIndex + offset
    let b0 = UInt32(self[base]) << 24
    let b1 = UInt32(self[base + 1]) << 16
    let b2 = UInt32(self[base + 2]) << 8
    let b3 = UInt32(self[base + 3])
    return Int32(bitPattern: b0 | b1 | b2 | b3)
  }

  func readBigEndianUInt32(at offset: Int) -> UInt32 {
    let base = startIndex + offset
    let b0 = UInt32(self[base]) << 24
    let b1 = UInt32(self[base + 1]) << 16
    let b2 = UInt32(self[base + 2]) << 8
    let b3 = UInt32(self[base + 3])
    return b0 | b1 | b2 | b3
  }
}
